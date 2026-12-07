import * as Y from "yjs";
import { newId } from "./deck";
import type { Agent } from "./proposals";

// What a request is about. No slide means the whole deck; boxes are on the
// slide.
export interface RequestScope {
  slideId?: string;
  boxIds?: string[];
}

export type RequestStatus = "open" | "claimed" | "done";

// Something a person asked an agent to do from inside the editor. Agents
// answer with proposals, so a request never changes the deck itself.
export interface AgentRequest {
  id: string;
  text: string;
  scope: RequestScope;
  askedBy: string;
  // The name of the one agent it's for. Without it, any agent can take it.
  forAgent?: string;
  status: RequestStatus;
  createdAt: number;
  claimedBy?: Agent;
  // The agent's last word on it, or who closed it.
  note?: string;
}

export type RequestResult = { ok: true } | { ok: false; reason: string };

export function requestsMap(doc: Y.Doc): Y.Map<AgentRequest> {
  return doc.getMap<AgentRequest>("requests");
}

export function listRequests(doc: Y.Doc): AgentRequest[] {
  return [...requestsMap(doc).values()]
    .filter(wellFormed)
    .sort((a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id));
}

export function askAgent(
  doc: Y.Doc,
  text: string,
  scope: RequestScope,
  askedBy: string,
  forAgent?: string,
): AgentRequest {
  const request: AgentRequest = {
    id: newId(),
    text,
    scope,
    askedBy,
    ...(forAgent ? { forAgent } : {}),
    status: "open",
    createdAt: Date.now(),
  };
  doc.transact(() => requestsMap(doc).set(request.id, request));
  return request;
}

// Whether an agent may see and take a request: it's for anyone, or for it.
export function isFor(request: AgentRequest, agentName: string): boolean {
  return !request.forAgent || request.forAgent === agentName;
}

// Why this agent can't work on the request, or null if it can. Claiming one
// it already holds is fine, so an agent can retry.
export function cantWorkOn(
  request: AgentRequest | undefined,
  agent: Agent,
): string | null {
  if (!request) return "No such request.";
  if (!isFor(request, agent.name))
    return `That request is for ${request.forAgent}, not ${agent.name}.`;
  if (request.status === "done") return "That request is already done.";
  if (request.claimedBy && request.claimedBy.name !== agent.name)
    return `${request.claimedBy.name} is already working on it.`;
  return null;
}

export function claimRequest(
  doc: Y.Doc,
  requestId: string,
  agent: Agent,
): RequestResult {
  return updateRequest(doc, requestId, agent, (r) => ({
    ...r,
    status: "claimed",
    claimedBy: agent,
  }));
}

export function finishRequest(
  doc: Y.Doc,
  requestId: string,
  agent: Agent,
  note?: string,
): RequestResult {
  return updateRequest(doc, requestId, agent, (r) => ({
    ...r,
    status: "done",
    claimedBy: agent,
    ...(note ? { note } : {}),
  }));
}

function updateRequest(
  doc: Y.Doc,
  requestId: string,
  agent: Agent,
  change: (request: AgentRequest) => AgentRequest,
): RequestResult {
  let result: RequestResult = { ok: false, reason: "No such request." };
  doc.transact(() => {
    const request = getRequest(doc, requestId);
    const reason = cantWorkOn(request, agent);
    if (reason) result = { ok: false, reason };
    else {
      requestsMap(doc).set(requestId, change(request!));
      result = { ok: true };
    }
  });
  return result;
}

// A person can close any request, such as one no agent picked up.
export function closeRequest(
  doc: Y.Doc,
  requestId: string,
  closedBy: string,
): void {
  doc.transact(() => {
    const request = getRequest(doc, requestId);
    if (request && request.status !== "done")
      requestsMap(doc).set(requestId, {
        ...request,
        status: "done",
        note: `Closed by ${closedBy}.`,
      });
  });
}

// Any client can write anything into the map. One entry that isn't shaped
// like the rest is left out, rather than breaking every agent's calls.
function wellFormed(entry: unknown): entry is AgentRequest {
  const e = entry as Partial<AgentRequest> | null;
  return (
    typeof e === "object" &&
    e !== null &&
    typeof e.id === "string" &&
    typeof e.createdAt === "number" &&
    typeof e.status === "string" &&
    typeof e.text === "string" &&
    typeof e.scope === "object" &&
    e.scope !== null
  );
}

export function getRequest(doc: Y.Doc, id: string): AgentRequest | undefined {
  const entry = requestsMap(doc).get(id);
  return wellFormed(entry) ? entry : undefined;
}
