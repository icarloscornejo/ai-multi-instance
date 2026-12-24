// A failure while drawing a conversation stays inside its panel: the terminal is a sibling of it.
import { Component, type ReactNode } from "react";
import { forgetConversation } from "../conversationStore";
import { Notice, panelClassName } from "./ConversationPanel";

interface Props {
  instanceId: string;
  id?: string;
  onOpenTerminal: () => void;
  children: ReactNode;
}

export class ConversationBoundary extends Component<Props, { failed: boolean }> {
  state = { failed: false };

  static getDerivedStateFromError(): { failed: boolean } {
    return { failed: true };
  }

  render(): ReactNode {
    if (!this.state.failed) return this.props.children;
    return (
      <div id={this.props.id} role="tabpanel" aria-label="Conversation" className={`${panelClassName} overflow-auto pt-[var(--phone-row,0px)]`}>
        <div role="alert" className="m-auto">
          <Notice
            notice={{
              title: "The conversation view stopped working",
              detail: "The session keeps running in the terminal.",
              warn: true,
              retry: true,
              terminal: true,
            }}
            docked={false}
            onRetry={() => {
              forgetConversation(this.props.instanceId);
              this.setState({ failed: false });
            }}
            onOpenTerminal={this.props.onOpenTerminal}
          />
        </div>
      </div>
    );
  }
}
