"""Four scoped agent paths with persisted state and an explicit failure handoff."""
import os
import re
import sqlite3
from typing import TypedDict
from langgraph.graph import StateGraph, START, END
from langgraph.types import RetryPolicy, interrupt
from langgraph.checkpoint.sqlite import SqliteSaver
from .providers import generate, ProviderUnavailable
from .store import RUNTIME

class State(TypedDict, total=False):
    agent: str
    language: str
    input: str
    documents: list[dict]
    sources: list[dict]
    output: str
    status: str
    provider: str
    approved: bool
    reviewer: str

def retrieve(state: State):
    # Honest lexical baseline. Vector indexing is supplied separately for PostgreSQL.
    words = set(re.findall(r"\w+", state["input"].lower()))
    scored = [(len(words & set(re.findall(r"\w+", (d["title"] + " " + d["content"]).lower()))), d) for d in state.get("documents", [])]
    return {"sources": [d for score, d in sorted(scored, key=lambda pair: pair[0], reverse=True)[:3] if score > 0]}

def draft(state: State):
    try:
        return {"output": generate(state["input"], state.get("sources", []), state["agent"], state["language"]), "status": "draft", "provider": "gemini"}
    except ProviderUnavailable:
        # Other agents do not silently invent a replacement clinical answer.
        return {"status": "handoff", "provider": "unavailable"}

def handoff(state: State):
    if state["agent"] == "receptionist":
        output = "AI provider unavailable. Staff review is required. "
        if state.get("sources"):
            output += "Approved source excerpts:\n" + "\n".join(f"[{s['title']}] {s['content']}" for s in state["sources"])
    else:
        output = "PROVIDER UNAVAILABLE — STAFF REVIEW REQUIRED\n\nSource input (unmodified):\n" + state["input"] + "\n\nAssessment and plan: not generated."
    return {"output": output, "status": "handoff"}

def review(state: State):
    if state["agent"] == "receptionist":
        return {}
    decision = interrupt({"action": "clinician_review", "draft": state["output"], "sources": state.get("sources", [])})
    return {"approved": bool(decision.get("approved")), "reviewer": decision.get("reviewer", ""), "output": decision.get("content", state["output"]), "status": "approved" if decision.get("approved") else "rejected"}

def build_graph(checkpointer):
    graph = StateGraph(State)
    graph.add_node("retrieve", retrieve, retry_policy=RetryPolicy(max_attempts=2))
    graph.add_node("draft", draft)
    graph.add_node("handoff", handoff)
    graph.add_node("review", review)
    graph.add_edge(START, "retrieve")
    graph.add_edge("retrieve", "draft")
    graph.add_conditional_edges("draft", lambda s: "handoff" if s["status"] == "handoff" else "review")
    graph.add_edge("handoff", "review")
    graph.add_edge("review", END)
    return graph.compile(checkpointer=checkpointer)

checkpoint_connection = sqlite3.connect(str(RUNTIME / "workflows.sqlite3"), check_same_thread=False)
graph = build_graph(SqliteSaver(checkpoint_connection))
