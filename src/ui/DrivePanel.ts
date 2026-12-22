import { CHANNEL_COLORS } from "./channels";
import type { ChallengeId, ChallengeStatus } from "../challenges/ChallengeSystem";

function el(tag: string, className: string, parent?: HTMLElement): HTMLElement {
  const e = document.createElement(tag);
  e.className = className;
  parent?.appendChild(e);
  return e;
}

/** Writes only on change, so a readout updated every frame does not touch the page every frame. */
function put(e: HTMLElement, text: string): void {
  if (e.textContent !== text) e.textContent = text;
}

export interface DriveReadout {
  name: string;
  /** m/s, signed. */
  speed: number;
  rpm: number;
  /** Winch rope paid out, m, or null when it is stowed. */
  winch: number | null;
}

/** Every goal there is. Which of them an environment has is up to ChallengeSystem.available(). */
export const GOALS: ReadonlyArray<{ id: ChallengeId; name: string; what: string }> = [
  { id: "lap", name: "Timed lap", what: "Drive through every gate, starting at the blue one." },
  { id: "jump", name: "Longest jump", what: "Take off from a ramp and land on your wheels." },
  { id: "demolition", name: "Demolition", what: "Flatten the tower with as few charges as you can." },
  { id: "block", name: "Tower block", what: "Bring it down inside the marked ground. Spare the house next door." },
  { id: "chimney", name: "Mill chimney", what: "Fell it into the marked zone. It falls over the corner you open." },
  { id: "bridge", name: "Truss bridge", what: "Drop the span with as few charges as you can." },
];

/** Speed readout, the prompt under the crosshair, the current goal and the list of goals. */
export class DrivePanel {
  private readonly dash: HTMLElement;
  private readonly speed: HTMLElement;
  private readonly unit: HTMLElement;
  private readonly needle: HTMLElement;
  private readonly winch: HTMLElement;
  private readonly goal: HTMLElement;
  private readonly goalTitle: HTMLElement;
  private readonly goalDetail: HTMLElement;
  private readonly goalBest: HTMLElement;
  private readonly list: HTMLElement;
  private readonly listTitle: HTMLElement;
  private readonly listHint: HTMLElement;
  private readonly rows = new Map<ChallengeId, { row: HTMLElement; key: HTMLElement; best: HTMLElement }>();
  private readonly noGoalKey: HTMLElement;
  private shown: readonly ChallengeId[] = [];
  private readonly prompt: HTMLElement;

  constructor(parent: HTMLElement) {
    this.dash = el("div", "panel dash", parent);
    this.speed = el("div", "dash-speed", this.dash);
    this.unit = el("div", "dash-unit", this.dash);
    this.needle = el("div", "dash-fill", el("div", "dash-bar", this.dash));
    this.winch = el("div", "dash-winch", this.dash);

    this.goal = el("div", "panel goal-card", parent);
    this.goalTitle = el("div", "goal-title", this.goal);
    this.goalDetail = el("div", "goal-detail", this.goal);
    this.goalBest = el("div", "goal-best", this.goal);

    this.list = el("div", "panel goal-list", parent);
    this.listTitle = el("div", "goal-list-title");
    this.listTitle.textContent = "Goals";
    for (const g of GOALS) {
      const row = el("div", "goal-row");
      const key = el("kbd", "", row);
      const text = el("div", "goal-row-text", row);
      el("div", "goal-row-name", text).textContent = g.name;
      el("div", "goal-row-what", text).textContent = g.what;
      this.rows.set(g.id, { row, key, best: el("div", "goal-row-best", row) });
    }
    const hint = (this.listHint = el("div", "goal-list-hint"));
    this.noGoalKey = el("kbd", "", hint);
    hint.append(" no goal ");
    el("kbd", "", hint).textContent = "J";
    hint.append(" close");

    this.prompt = el("div", "use-prompt", parent);
  }

  setDrive(d: DriveReadout | null): void {
    this.dash.classList.toggle("visible", d !== null);
    if (!d) return;
    put(this.speed, String(Math.round(Math.abs(d.speed) * 3.6)));
    put(this.unit, d.speed < -0.5 ? "km/h · R" : "km/h");
    this.needle.style.transform = `scaleX(${Math.min(1, Math.max(0.02, d.rpm)).toFixed(3)})`;
    put(this.winch, d.winch === null ? `${d.name} · winch stowed` : `${d.name} · winch ${d.winch.toFixed(1)} m`);
  }

  setGoal(s: ChallengeStatus | null): void {
    this.goal.classList.toggle("visible", s !== null);
    if (!s) return;
    this.goal.dataset.state = s.state;
    put(this.goalTitle, s.title);
    put(this.goalDetail, s.result ? `${s.result}${s.detail ? ` · ${s.detail}` : ""}` : s.detail);
    put(this.goalBest, s.best ? `Best ${s.best}` : "No best yet");
  }

  get listOpen(): boolean {
    return this.list.classList.contains("visible");
  }

  /** The goals on the open list, in the order they are numbered from 1. The number after the last is "no goal". */
  get goals(): readonly ChallengeId[] {
    return this.listOpen ? this.shown : [];
  }

  /** Opens the list with these goals, in this order, and the best result of each. Null closes it. */
  setList(bests: ReadonlyMap<ChallengeId, string | null> | null): void {
    this.list.classList.toggle("visible", bests !== null);
    if (!bests) return; // the rows stay as they are while the list fades
    this.shown = [...bests.keys()];
    const rows = this.shown.map((id, i) => {
      const { row, key, best } = this.rows.get(id)!;
      put(key, String(i + 1));
      put(best, bests.get(id) ?? "—");
      return row;
    });
    put(this.noGoalKey, String(rows.length + 1));
    this.list.replaceChildren(this.listTitle, ...rows, this.listHint);
  }

  /** What E would do right now. `channel` colours the dot for gadgets. */
  setPrompt(text: string | null, channel: number | null = null): void {
    this.prompt.classList.toggle("visible", text !== null);
    if (text === null) return;
    const html = `<kbd>E</kbd>${channel === null ? "" : `<span class="channel-dot" style="background:${CHANNEL_COLORS[channel]}"></span>`}${text}`;
    if (this.prompt.innerHTML !== html) this.prompt.innerHTML = html;
  }
}
