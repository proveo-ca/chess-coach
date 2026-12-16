// SPEC: _spec/archive/chess-ui-primitives.puml, _spec/apps/starchess/architecture/board-entities.puml
import { Show } from "solid-js";
import type { Component } from "solid-js";

export interface IconProps {
  size?: number;
}

export const ChevronLeftIcon: Component<IconProps> = (props) => {
  const s = () => props.size ?? 20;
  return (
    <svg
      width={s()}
      height={s()}
      viewBox="0 0 20 20"
      fill="none"
      stroke="currentColor"
      stroke-width="2"
      stroke-linecap="round"
      stroke-linejoin="round"
    >
      <polyline points="13,4 7,10 13,16" />
    </svg>
  );
};

export const BackArrowIcon: Component<IconProps> = (props) => {
  const s = () => props.size ?? 20;
  return (
    <svg
      width={s()}
      height={s()}
      viewBox="0 0 20 20"
      fill="none"
      stroke="currentColor"
      stroke-width="2"
      stroke-linecap="round"
      stroke-linejoin="round"
    >
      <polyline points="8,14 3,9 8,4" />
      <path d="M17 17v-5a3 3 0 0 0-3-3H3" />
    </svg>
  );
};

export const ChevronRightIcon: Component<IconProps> = (props) => {
  const s = () => props.size ?? 20;
  return (
    <svg
      width={s()}
      height={s()}
      viewBox="0 0 20 20"
      fill="none"
      stroke="currentColor"
      stroke-width="2"
      stroke-linecap="round"
      stroke-linejoin="round"
    >
      <polyline points="7,4 13,10 7,16" />
    </svg>
  );
};

export const HintIcon: Component<IconProps> = (props) => {
  const s = () => props.size ?? 20;
  return (
    <svg
      width={s()}
      height={s()}
      viewBox="0 0 20 20"
      fill="none"
      stroke="currentColor"
      stroke-width="2"
      stroke-linecap="round"
      stroke-linejoin="round"
    >
      <circle cx="10" cy="10" r="8" />
      <path d="M7.5 7.5a2.5 2.5 0 0 1 4.5 1.5c0 1.5-2 2-2 3.5" />
      <circle cx="10" cy="14.5" r="0.5" fill="currentColor" stroke="none" />
    </svg>
  );
};

export const ShareIcon: Component<IconProps> = (props) => {
  const s = () => props.size ?? 20;
  return (
    <svg
      width={s()}
      height={s()}
      viewBox="0 0 20 20"
      fill="none"
      stroke="currentColor"
      stroke-width="2"
      stroke-linecap="round"
      stroke-linejoin="round"
    >
      <path d="M13 6h2a1 1 0 0 1 1 1v8a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h2" />
      <polyline points="7,5 10,2 13,5" />
      <line x1="10" y1="2" x2="10" y2="11" />
    </svg>
  );
};

export const PlusCircleIcon: Component<IconProps> = (props) => {
  const s = () => props.size ?? 20;
  return (
    <svg
      width={s()}
      height={s()}
      viewBox="0 0 20 20"
      fill="none"
      stroke="currentColor"
      stroke-width="2"
      stroke-linecap="round"
      stroke-linejoin="round"
    >
      <circle cx="10" cy="10" r="8" />
      <line x1="10" y1="6" x2="10" y2="14" />
      <line x1="6" y1="10" x2="14" y2="10" />
    </svg>
  );
};

export const StarIcon: Component<IconProps> = (props) => {
  const s = () => props.size ?? 20;
  return (
    <svg width={s()} height={s()} viewBox="0 0 20 20" fill="currentColor" stroke="none">
      <polygon points="10,2 12.4,7.2 18,7.8 13.8,11.6 15,17.2 10,14.4 5,17.2 6.2,11.6 2,7.8 7.6,7.2" />
    </svg>
  );
};

export const CheckIcon: Component<IconProps> = (props) => {
  const s = () => props.size ?? 20;
  return (
    <svg
      width={s()}
      height={s()}
      viewBox="0 0 20 20"
      fill="none"
      stroke="currentColor"
      stroke-width="2.5"
      stroke-linecap="round"
      stroke-linejoin="round"
    >
      <polyline points="4,10 8.5,14.5 16,5.5" />
    </svg>
  );
};

export const DiceIcon: Component<IconProps> = (props) => {
  const s = () => props.size ?? 20;
  return (
    <svg
      width={s()}
      height={s()}
      viewBox="0 0 20 20"
      fill="none"
      stroke="currentColor"
      stroke-width="1.5"
      stroke-linecap="round"
      stroke-linejoin="round"
    >
      <rect x="3" y="3" width="14" height="14" rx="2" />
      <circle cx="7" cy="7" r="1" fill="currentColor" stroke="none" />
      <circle cx="10" cy="10" r="1" fill="currentColor" stroke="none" />
      <circle cx="13" cy="13" r="1" fill="currentColor" stroke="none" />
    </svg>
  );
};

export const HamburgerIcon: Component<IconProps> = (props) => {
  const s = () => props.size ?? 20;
  return (
    <svg
      width={s()}
      height={s()}
      viewBox="0 0 20 20"
      fill="none"
      stroke="currentColor"
      stroke-width="2"
      stroke-linecap="round"
    >
      <line x1="3" y1="5" x2="17" y2="5" />
      <line x1="3" y1="10" x2="17" y2="10" />
      <line x1="3" y1="15" x2="17" y2="15" />
    </svg>
  );
};

export const CogIcon: Component<IconProps> = (props) => {
  const s = () => props.size ?? 20;
  return (
    <svg
      width={s()}
      height={s()}
      viewBox="0 0 20 20"
      fill="none"
      stroke="currentColor"
      stroke-width="1.4"
      stroke-linecap="round"
      stroke-linejoin="round"
    >
      <path d="M11.4 1.5 L11.7 3.7 L12.9 4.2 L14.7 2.9 L16.3 4.5 L15 6.3 L15.5 7.5 L17.7 7.8 L17.7 12.2 L15.5 12.5 L15 13.7 L16.3 15.5 L14.7 17.1 L12.9 15.8 L11.7 16.3 L11.4 18.5 L8.6 18.5 L8.3 16.3 L7.1 15.8 L5.3 17.1 L3.7 15.5 L5 13.7 L4.5 12.5 L2.3 12.2 L2.3 7.8 L4.5 7.5 L5 6.3 L3.7 4.5 L5.3 2.9 L7.1 4.2 L8.3 3.7 L8.6 1.5 Z" />
      <circle cx="10" cy="10" r="2.5" />
    </svg>
  );
};

export const FlagIcon: Component<IconProps> = (props) => {
  const s = () => props.size ?? 20;
  return (
    <svg
      width={s()}
      height={s()}
      viewBox="0 0 20 20"
      fill="none"
      stroke="currentColor"
      stroke-width="1.5"
      stroke-linecap="round"
      stroke-linejoin="round"
    >
      <line x1="4" y1="3" x2="4" y2="17" />
      <path d="M4 3 L15 3 L12 7 L15 11 L4 11" fill="currentColor" opacity="0.3" />
      <path d="M4 3 L15 3 L12 7 L15 11 L4 11" />
    </svg>
  );
};

export const SearchIcon: Component<IconProps> = (props) => {
  const s = () => props.size ?? 20;
  return (
    <svg
      width={s()}
      height={s()}
      viewBox="0 0 20 20"
      fill="none"
      stroke="currentColor"
      stroke-width="2"
      stroke-linecap="round"
      stroke-linejoin="round"
    >
      <circle cx="9" cy="9" r="5" />
      <line x1="13" y1="13" x2="17" y2="17" />
    </svg>
  );
};

export const BookIcon: Component<IconProps> = (props) => {
  const s = () => props.size ?? 20;
  return (
    <svg
      width={s()}
      height={s()}
      viewBox="0 0 20 20"
      fill="none"
      stroke="currentColor"
      stroke-width="1.5"
      stroke-linecap="round"
      stroke-linejoin="round"
    >
      <path d="M2 4 C2 4 5 3 10 5 C15 3 18 4 18 4 L18 16 C18 16 15 15 10 17 C5 15 2 16 2 16 Z" />
      <line x1="10" y1="5" x2="10" y2="17" />
    </svg>
  );
};

export const FlipBoardIcon: Component<IconProps> = (props) => {
  const s = () => props.size ?? 20;
  return (
    <svg
      width={s()}
      height={s()}
      viewBox="0 0 20 20"
      fill="none"
      stroke="currentColor"
      stroke-width="2"
      stroke-linecap="round"
      stroke-linejoin="round"
    >
      <line x1="3" y1="7" x2="14" y2="7" />
      <polyline points="11,4 14,7 11,10" />
      <line x1="6" y1="13" x2="17" y2="13" />
      <polyline points="9,10 6,13 9,16" />
    </svg>
  );
};

export const SignalIcon: Component<IconProps> = (props) => {
  const s = () => props.size ?? 20;
  return (
    <svg
      width={s()}
      height={s()}
      viewBox="0 0 20 20"
      fill="none"
      stroke="currentColor"
      stroke-width="2"
      stroke-linecap="round"
      stroke-linejoin="round"
    >
      <path d="M3 7.5a10 10 0 0 1 14 0" />
      <path d="M5.8 10.6a6 6 0 0 1 8.4 0" />
      <circle cx="10" cy="14.5" r="1" fill="currentColor" stroke="none" />
    </svg>
  );
};

export const MineralsIcon: Component<IconProps> = (props) => {
  const s = () => props.size ?? 18;
  return (
    <svg width={s()} height={s()} viewBox="0 0 18 18" fill="none" aria-hidden="true">
      <rect x="2" y="8" width="6" height="6" rx="1" fill="currentColor" opacity="0.9" />
      <rect x="10" y="8" width="6" height="6" rx="1" fill="currentColor" opacity="0.75" />
      <rect x="6" y="3" width="6" height="6" rx="1" fill="currentColor" />
    </svg>
  );
};

export const VespeneIcon: Component<IconProps> = (props) => {
  const s = () => props.size ?? 18;
  return (
    <svg width={s()} height={s()} viewBox="0 0 18 18" fill="none" aria-hidden="true">
      <rect
        x="5"
        y="3"
        width="8"
        height="12"
        rx="2"
        stroke="currentColor"
        stroke-width="1.4"
        fill="currentColor"
        fill-opacity="0.25"
      />
      <rect x="7" y="1.5" width="4" height="2" rx="0.6" fill="currentColor" />
      <path
        d="M7.5 8.5c1.2-1.5 3.8-1.5 5 0"
        stroke="currentColor"
        stroke-width="1.2"
        stroke-linecap="round"
        fill="none"
        opacity="0.85"
      />
    </svg>
  );
};

export const SupplyIcon: Component<IconProps> = (props) => {
  const s = () => props.size ?? 18;
  return (
    <svg width={s()} height={s()} viewBox="0 0 18 18" fill="none" aria-hidden="true">
      <rect x="1.5" y="10" width="5" height="5" rx="0.8" fill="currentColor" opacity="0.7" />
      <rect x="5" y="6" width="5" height="5" rx="0.8" fill="currentColor" opacity="0.85" />
      <circle cx="13" cy="6.5" r="2.2" fill="currentColor" />
      <path
        d="M9.5 15.5c0-2 1.6-3.5 3.5-3.5s3.5 1.5 3.5 3.5"
        stroke="currentColor"
        stroke-width="1.4"
        stroke-linecap="round"
        fill="none"
      />
    </svg>
  );
};

export const TimerIcon: Component<IconProps & { value?: number | string }> = (props) => {
  const s = () => props.size ?? 18;
  return (
    <span
      aria-hidden="true"
      style={{
        display: "inline-flex",
        "align-items": "center",
        gap: "0.2rem",
        "font-size": `${Math.round(s() * 0.8)}px`,
        "font-weight": "700",
        "line-height": "1",
      }}
    >
      <svg width={s()} height={s()} viewBox="0 0 18 18" fill="none">
        <circle cx="9" cy="10" r="6" stroke="currentColor" stroke-width="1.4" />
        <path d="M9 7v3l2 2" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" />
        <path d="M7 1.8h4" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" />
        <path d="M9 1.8V4" stroke="currentColor" stroke-width="1.4" />
      </svg>
      <Show when={props.value != null}>
        <span>{props.value}</span>
      </Show>
    </span>
  );
};

export const LoadFenIcon: Component<IconProps> = (props) => {
  const s = () => props.size ?? 20;
  return (
    <svg
      width={s()}
      height={s()}
      viewBox="0 0 20 20"
      fill="none"
      stroke="currentColor"
      stroke-width="2"
      stroke-linecap="round"
      stroke-linejoin="round"
    >
      <path d="M5 3h6l4 4v10H5z" />
      <polyline points="11,3 11,7 15,7" />
      <line x1="10" y1="9" x2="10" y2="15" />
      <polyline points="7,12 10,15 13,12" />
    </svg>
  );
};
