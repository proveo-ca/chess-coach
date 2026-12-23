// SPEC: _spec/apps/starchess/screens.puml, _spec/apps/chess/responsiveness/rules.md, _spec/apps/starchess/architecture/reactivity/components.md
import { Show, createEffect, createMemo, on, type Component } from "solid-js";

import { ChatBubble } from "@chess-coach/ui-web/primitives/ChatBubble";
import styles from "~/components/features/TutorialGuideBubble.module.css";
import type { TutorialReactionAction } from "~/types/tutorial";

export type TutorialGuideBubbleProps = {
  message: string;
  lineKey: string;
  onDismiss: () => void;
  action?: TutorialReactionAction;
  onAction?: (action: TutorialReactionAction) => void;
  /** `success` marks the objective complete — check mark + accent. */
  variant?: "coach" | "success";
  /**
   * Milliseconds until the action fires on its own. Draws a border around the
   * button over exactly this long, so the auto-press is visible before it
   * happens rather than surprising the player.
   */
  autoAdvanceMs?: number;
  inBanner?: boolean;
};

export const TutorialGuideBubble: Component<TutorialGuideBubbleProps> = (
  props,
) => {
  const variant = createMemo(() => props.variant ?? "coach");
  const counting = createMemo(() => props.autoAdvanceMs != null);
  let bannerCopy: HTMLDivElement | undefined;

  createEffect(on(() => props.lineKey, () => {
    if (bannerCopy) bannerCopy.scrollTop = 0;
  }));

  const open = () => !!props.message.trim() || (props.inBanner && !!props.action);
  const showMessage = () =>
    props.inBanner ||
    !(variant() === "success" && props.action?.kind === "nextLesson");

  const narration = () => (
    <>
      <Show when={variant() === "success"}>
        <span class={styles.successMark} data-testid="tutorial-objective-complete">
          ✓ Objective complete
        </span>
      </Show>
      <Show when={showMessage()}>
        <span class={styles.message}>{props.message}</span>
      </Show>
    </>
  );

  const dismissButton = () => (
    <button
      type="button"
      class={styles.dismiss}
      aria-label="Dismiss message"
      data-testid="tutorial-selena-bubble-dismiss"
      onClick={() => props.onDismiss()}
    >
      ×
    </button>
  );

  const body = () => (
    <div class={styles.body}>
      <Show
        when={props.inBanner}
        fallback={
          <>
            <span class={styles.dismissSpace} aria-hidden="true" />
            {narration()}
          </>
        }
      >
        <div
          class={styles.bannerCopy}
          ref={(el) => {
            bannerCopy = el;
          }}
          role="region"
          aria-label="Coach narration"
          tabindex={0}
        >
          {narration()}
        </div>
        {dismissButton()}
      </Show>
      <Show when={props.action}>
        {(action) => {
          const label = () =>
            action().label ?? (action().kind === "retryLesson" ? "Retry lesson" : "Next lesson →");
          return (
            <button
              type="button"
              class={styles.action}
              classList={{ [styles.counting!]: counting() }}
              style={
                counting()
                  ? { "--auto-advance": `${props.autoAdvanceMs}ms` }
                  : undefined
              }
              aria-label={props.inBanner ? label() : undefined}
              data-testid={
                action().kind === "retryLesson"
                  ? "tutorial-selena-retry"
                  : action().kind === "nextLesson"
                    ? "tutorial-next-lesson"
                    : "tutorial-selena-action"
              }
              onClick={() => props.onAction?.(action())}
            >
              <Show when={counting()}>
                <svg
                  class={styles.countdown}
                  data-testid="tutorial-next-countdown"
                  aria-hidden="true"
                >
                  <rect
                    x="0"
                    y="0"
                    width="100%"
                    height="100%"
                    rx="6"
                    pathLength="100"
                  />
                </svg>
              </Show>
              <span class={styles.actionLabel}>
                {props.inBanner ? (action().kind === "retryLesson" ? "Retry >" : "Next >") : label()}
              </span>
            </button>
          );
        }}
      </Show>
    </div>
  );

  return (
    <Show when={open()}>
      <div
        class={`tutorial-guide-bubble ${styles.dock}`}
        classList={{
          [styles.success!]: variant() === "success",
          [styles.bannerDock!]: props.inBanner,
        }}
        data-testid="tutorial-guide-bubble"
        data-variant={variant()}
      >
        <Show
          when={props.inBanner}
          fallback={
            <>
              <ChatBubble testId="tutorial-selena-bubble" class={styles.bubble}>
                {body()}
              </ChatBubble>
              {dismissButton()}
            </>
          }
        >
          <div class={`${styles.bubble} ${styles.bannerBubble}`} data-testid="tutorial-selena-bubble">
            {body()}
          </div>
        </Show>
      </div>
    </Show>
  );
};
