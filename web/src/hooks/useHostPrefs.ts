import { useSyncExternalStore } from "react";
import { getHostConversationWidth, getHostTextSize, HOST_PREF_CHANGE_EVENT, type TextSizeScope } from "../hostPrefs";

function subscribe(onChange: () => void): () => void {
  window.addEventListener(HOST_PREF_CHANGE_EVENT, onChange);
  return () => window.removeEventListener(HOST_PREF_CHANGE_EVENT, onChange);
}

export function useTextSize(scope: TextSizeScope, phone: boolean): number {
  const read = (): number => getHostTextSize(scope, phone);
  return useSyncExternalStore(subscribe, read, read);
}

export function useConversationWidth(): number {
  return useSyncExternalStore(subscribe, getHostConversationWidth, getHostConversationWidth);
}
