// SPEC: _spec/ml-live-evaluation.puml
import {
  OPENING_STORED_MATERIAL,
  type ScFenSnapshot,
  type StarChessColor,
} from "@chess-coach/starchess-core";
import {
  COMPONENT_KEYS,
  MINERAL_POINTS,
  evaluatePosition,
  type Evaluation,
  type EvaluationComponents,
} from "@chess-coach/starchess-ml/evaluation";
import { createMemo, createUniqueId, For, Show, type Component, type JSX } from "solid-js";

import { useMediaQuery } from "~/hooks/useMediaQuery";
import styles from "~/presentation/hud/components/PositionEvaluation.module.css";

const labels: Record<keyof EvaluationComponents, string> = {
  bank: "Banked minerals",
  supply: "Supply",
  gas: "Gas",
  vision: "Vision",
  positioning: "Positioning",
  defense: "Defense",
  cc: "CC health",
};

const signed = (value: number) => value > 0 ? `+${value}` : String(value);
const tone = (value: number) => value > 0 ? styles.gain : value < 0 ? styles.loss : styles.neutral;
const score = (point: Evaluation) => point.outcome ?? signed(point.total);
const turn = (point: Evaluation) => Math.max(1, point.turn);

type Scrubber = {
  index: number;
  busy: boolean;
  onSeek: (index: number) => void;
};

const Chart: Component<Scrubber & { series: readonly Evaluation[] }> = (props) => {
  const id = createUniqueId();
  const last = () => props.series.length - 1;
  const current = () => props.series[props.index]!;
  const scale = createMemo(() =>
    Math.max(MINERAL_POINTS, ...props.series.map(p => p.outcome ? 0 : Math.abs(p.total))));
  const x = (i: number) => 6 + 288 * i / Math.max(1, last());
  const y = (point: Evaluation) => 56 - 48 * (
    point.outcome ? Math.sign(point.total) : point.total / scale()
  );
  const path = createMemo(() => "M" + props.series.map((p, i) => `${x(i)},${y(p)}`).join(" L"));
  return (
    <div>
      <div class={styles.plot}>
        <svg viewBox="0 0 300 112" aria-hidden="true">
          <defs>
            <linearGradient id={id} x1="0" y1="0" x2="0" y2="112" gradientUnits="userSpaceOnUse">
              <stop offset="50%" stop-color="var(--sc-guide-green)" />
              <stop offset="50%" stop-color="#ff907d" />
            </linearGradient>
          </defs>
          <path d="M6,8 H294 M6,104 H294" stroke="#30404c" />
          <path d="M6,56 H294" stroke="#91a2b1" stroke-dasharray="3 4" />
          <path d={`${path()} L${x(last())},56 L6,56 Z`} fill={`url(#${id})`} opacity=".22" />
          <path d={path()} stroke={`url(#${id})`} stroke-width="2" stroke-linejoin="round" fill="none" />
          <path d={`M${x(props.index)},4 V108`} stroke="#fff" opacity=".65" />
          <circle cx={x(props.index)} cy={y(current())} r="4" fill="#12171c" stroke="#fff" stroke-width="2" />
        </svg>
        <input
          type="range"
          aria-label="Review position"
          aria-valuetext={`Turn ${turn(current())}, position ${props.index + 1}, ${score(current())}`}
          min={0}
          max={last()}
          value={props.index}
          disabled={props.busy || last() === 0}
          onInput={event => props.onSeek(event.currentTarget.valueAsNumber)}
        />
      </div>
      <div class={styles.axis}>
        <span>Start</span>
        <span>Turn {turn(current())} · Position {props.index + 1}</span>
        <span>End</span>
      </div>
    </div>
  );
};

const Panel: Component<{
  point: Evaluation;
  previous?: Evaluation;
  bankEstimated: boolean;
  docked?: boolean;
  children?: JSX.Element;
}> = (props) => {
  let dialog!: HTMLDialogElement;
  const perspective = () => props.point.side === "w" ? "Blue" : "Red";
  const content = () => (
    <>
      <div class={styles.heading}>
        <div>
          <div class={styles.scope}>{perspective()} · Full board</div>
          <strong class={tone(props.point.total)} data-testid="evaluation-score">
            {score(props.point)}
          </strong>
          <Show when={!props.point.outcome && props.previous}>
            {previous => {
              const delta = () => props.point.total - previous().total;
              return <span class={tone(delta())}> Δ {signed(delta())}</span>;
            }}
          </Show>
        </div>
        <Show when={!props.docked}>
          <button class={styles.close} aria-label="Close evaluation" onClick={() => dialog.close()}>×</button>
        </Show>
      </div>
      {props.children}
      <table class={styles.breakdown}>
        <thead>
          <tr><th>Factor</th><th>Points</th><th>Change</th></tr>
        </thead>
        <tbody>
          <For each={COMPONENT_KEYS}>{key => {
            const value = () => props.point.components[key];
            const delta = () => value() - (props.previous?.components[key] ?? value());
            const terminal = () => key === "cc" && props.point.outcome;
            return (
              <tr>
                <th scope="row">
                  {labels[key]}{key === "bank" && props.bankEstimated ? " (estimated)" : ""}
                </th>
                <td>{terminal() ? "Final" : signed(value())}</td>
                <td class={terminal() ? styles.neutral : tone(delta())}>
                  {terminal() || !props.previous ? "—" : signed(delta())}
                </td>
              </tr>
            );
          }}</For>
        </tbody>
      </table>
      <div class={styles.hint}>
        {MINERAL_POINTS} points = 1 mineral
      </div>
    </>
  );
  return (
    <Show when={props.docked} fallback={
      <>
        <button
          class={styles.pill}
          aria-label={`Open position evaluation, ${perspective()} full board, ${score(props.point)}`}
          aria-haspopup="dialog"
          onClick={() => dialog.showModal()}
        >
          <span>Eval</span>
          <b class={tone(props.point.total)}>{score(props.point)}</b>
        </button>
        <dialog ref={el => { dialog = el; }} class={styles.panel} aria-label="Position evaluation">{content()}</dialog>
      </>
    }>
      <aside class={styles.panel} aria-label="Position evaluation">{content()}</aside>
    </Show>
  );
};

export const ReviewEvaluation: Component<Scrubber & {
  snapshots: readonly ScFenSnapshot[];
  bankEstimated: boolean;
  side: StarChessColor;
}> = (props) => {
  const docked = useMediaQuery("(min-width: 1200px) and (min-height: 600px)");
  const snapshots = createMemo(() => props.snapshots);
  const series = createMemo(() => {
    return snapshots().map(snapshot => {
      const bank = snapshot.stored ?? { w: OPENING_STORED_MATERIAL, b: OPENING_STORED_MATERIAL };
      return evaluatePosition(snapshot, bank, props.side);
    });
  });
  return (
    <Panel
      docked={docked()}
      point={series()[props.index]!}
      previous={series()[props.index - 1]}
      bankEstimated={props.bankEstimated || !snapshots()[props.index]?.stored}
    >
      <Chart series={series()} index={props.index} busy={props.busy} onSeek={props.onSeek} />
    </Panel>
  );
};
