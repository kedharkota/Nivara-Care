/** Whether the clinic is still accepting a response in this conversation. */
export function needsPatientReply(c: { status: string; type: string; messages: { options?: unknown[] }[] }) {
  if (c.status === "Closed") return false;
  return c.status === "Open" || c.type === "doctor_message" || (c.status === "Answered" && !!c.messages.at(-1)?.options?.length);
}
