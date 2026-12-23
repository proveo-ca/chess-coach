// SPEC: _spec/apps/starchess/architecture/board-entities.puml
import type { Component } from "solid-js";

import styles from "~/presentation/animations/components/FragImpact.module.css";

export const FragImpact: Component<{ source: "mine" | "hoverbike" }> = (props) => (
  <div
    class={styles.impact}
    classList={{ [styles.mine]: props.source === "mine" }}
    data-part={`${props.source}-frag`}
    aria-hidden="true"
  >
    <div class={styles.grey} />
  </div>
);
