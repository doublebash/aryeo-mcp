import { ToolError } from "@bashco/mcp-toolkit";

/** A request this Worker refuses itself, before (or between) Aryeo calls. */
export function refuse(userMessage: string, internalMessage: string = userMessage): ToolError {
  return new ToolError({ userMessage, internalMessage, status: 422, upstreamName: "Aryeo" });
}
