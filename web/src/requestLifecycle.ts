// What becomes of the request card: the server lists only what is still open, so what it stops
// listing was answered somewhere or ran out of time.
import type { PendingRequest } from "./types";

// The server drops a request shortly before its deadline; phone clocks drift.
const EXPIRY_SLACK_MS = 10_000;

export type CardPhase = "pending" | "sent" | "resolved" | "expired";

export interface Card {
  request: PendingRequest;
  phase: CardPhase;
}

export interface CardState {
  card?: Card;
  // Sent, or refused as closed: a late reply must not put their buttons back.
  done: readonly string[];
  // The number of the newest poll applied.
  poll: number;
}

export const NO_REQUESTS: CardState = { done: [], poll: 0 };

// `dispatched` answered it, `closed` says nobody can any more, `failed` leaves it open.
export type AnswerOutcome = "dispatched" | "closed" | "failed";

const isOpen = ({ phase }: Card): boolean => phase === "pending" || phase === "sent";

export function listed(state: CardState, poll: number, found: PendingRequest | undefined, now: number): CardState {
  if (poll <= state.poll) return state;
  const { card, done } = state;
  if (found !== undefined) {
    if (!done.includes(found.requestId)) return { done, poll, card: { request: found, phase: "pending" } };
    // Its closed card stays closed; a dismissed one does not come back.
    return { done, poll, card: card?.request.requestId === found.requestId ? card : undefined };
  }
  if (card === undefined || !isOpen(card)) return { done, poll, card };
  if (card.phase === "sent") return { done, poll };
  const phase: CardPhase = now >= Date.parse(card.request.expiresAt) - EXPIRY_SLACK_MS ? "expired" : "resolved";
  return { done, poll, card: { request: card.request, phase } };
}

export function sending(state: CardState): CardState {
  const { card, done } = state;
  if (card?.phase !== "pending") return state;
  return { ...state, done: [...done, card.request.requestId], card: { ...card, phase: "sent" } };
}

export function answered(state: CardState, requestId: string, outcome: AnswerOutcome): CardState {
  if (outcome === "dispatched") return state;
  const card: Card | undefined = state.card?.request.requestId === requestId ? state.card : undefined;
  if (outcome === "closed") return card === undefined ? state : { ...state, card: { ...card, phase: "resolved" } };
  const done: string[] = state.done.filter((id) => id !== requestId);
  return { ...state, done, card: card?.phase === "sent" ? { ...card, phase: "pending" } : state.card };
}

export function dismissed(state: CardState): CardState {
  return state.card === undefined || isOpen(state.card) ? state : { ...state, card: undefined };
}
