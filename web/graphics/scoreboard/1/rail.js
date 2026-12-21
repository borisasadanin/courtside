export default `
:host([data-rail]) { inset: 0; }

.scoreboard[data-rail="true"] {
  inset: 0;
  width: 100%;
  container: none;
  font-size: 10cqw;
}

[data-rail="true"] .frame {
  display: flex;
  flex-direction: column;
  width: 100%;
  height: 100%;
}

.scoreboard[data-rail="true"] .board {
  display: grid;
  grid-template: 24cqh repeat(2, minmax(0, 1fr)) / minmax(0, 1fr);
  flex: 1;
  width: 100%;
  min-height: 0;
  padding: 0;
  border: 0;
  border-radius: 0;
  background: var(--time-face);
  box-shadow: none;
}

[data-rail="true"][data-theme="standard"] {
  --accent: #ffd069;
  --time-face: #101927;
  --sponsor-face: #101d31;
}

.scoreboard[data-rail="true"] .board::before { display: none; }
[data-rail="true"][data-theme="standard"] .board:has(.time[hidden]) {
  grid-template-rows: 0 repeat(2, minmax(0, 1fr));
}

[data-rail="true"] .time {
  grid-row: 1;
  flex-direction: column;
  justify-content: center;
  gap: 1.8cqh;
  margin: 0;
  padding: 0;
  border: 0;
  background: linear-gradient(160deg, #ffffff0b, transparent 85%), var(--time-face);
}

[data-rail="true"] .period {
  padding: 0;
  background: none;
  color: #e2e9f5;
  font-weight: 800;
  letter-spacing: .1em;
  text-transform: uppercase;
  line-height: 1.1;
}

[data-rail="true"] .period .short-label {
  font-size: min(19cqw, 4.4cqh, calc(125cqw / var(--label-length, 1)));
}

.scoreboard[data-rail="true"] .clock {
  min-width: 0;
  color: var(--accent);
  font-size: min(32cqw, 8cqh, calc(137cqw / var(--label-length, 1)));
  font-weight: 820;
  line-height: 1.18;
  letter-spacing: -.045em;
}

.scoreboard[data-rail="true"] .clock.seconds { color: var(--clock-seconds); }

.scoreboard[data-rail="true"] .team {
  position: relative;
  isolation: isolate;
  flex-direction: column;
  justify-content: center;
  width: 100%;
  gap: 1.4cqh;
  margin: 0;
  padding: 0;
  border: 0;
  overflow: hidden;
  background: linear-gradient(150deg, color-mix(in srgb, var(--team-color) 26%, transparent), transparent 75%), var(--face);
}

[data-rail="true"] .own { grid-row: 2; }
[data-rail="true"] .opponent { grid-row: 3; }
[data-rail="true"][data-theme="standard"] .team {
  background: linear-gradient(135deg,
    color-mix(in srgb, var(--team-color) 84%, #060f20),
    color-mix(in srgb, var(--team-color) 45%, #030919));
}

[data-rail="true"] .team::before {
  position: absolute;
  inset: 0 0 auto;
  height: max(1px, .57cqh);
  background: var(--team-color);
  content: "";
}

[data-rail="true"] .team::after {
  position: absolute;
  z-index: -1;
  inset: 0;
  opacity: .105;
  background: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 120 150' fill='none' stroke='%23fff' stroke-width='1.4'%3E%3Cg transform='rotate(-34 88 100)'%3E%3Ccircle cx='88' cy='100' r='85'/%3E%3Cpath d='M3 100h170M88 15v170M28 40c45 25 45 95 0 120M148 40c-45 25-45 95 0 120'/%3E%3C/g%3E%3C/svg%3E") center / cover no-repeat;
  content: "";
}

[data-rail="true"] .opponent::after { transform: scaleX(-1); }
[data-rail="true"] .team-logo { display: none; }
[data-rail="true"] .team-name {
  flex: none;
  width: 94%;
  font-weight: 830;
  line-height: 1.12;
  text-align: center;
  text-transform: uppercase;
  letter-spacing: .07em;
  text-shadow: 0 1px 3px #0008;
}

[data-rail="true"] .team-name .short-label,
[data-rail="true"] .team-name .rail-label,
[data-rail="true"] .sponsor-name {
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 2;
  overflow: hidden;
  overflow-wrap: anywhere;
  white-space: normal;
  text-wrap: balance;
}

[data-rail="true"] .team-name .short-label {
  display: -webkit-box;
  font-size: min(25cqw, 6cqh, calc(248cqw / var(--label-length, 1)));
}

[data-rail="true"] .score {
  align-self: center;
  width: 88%;
  margin: 0;
  border-radius: .13em;
  font-size: min(58cqw, 15cqh, calc(135cqw / var(--label-length, 1)));
  font-weight: 880;
  line-height: 1.18;
  letter-spacing: -.045em;
  text-shadow: 0 .035em .05em #0003;
}

[data-rail="true"][data-theme="standard"] .score { --score-face: transparent; }
@media (prefers-reduced-motion: no-preference) {
  [data-rail="true"] .score.is-new { animation-name: rail-point-scored; }
}

@keyframes rail-point-scored {
  0%, 20% { background: #fff; color: #141c27; transform: scale(1.06); }
  100% { background: var(--score-face); color: var(--score-ink, #fff); }
}

.scoreboard[data-rail="true"] .season-art {
  position: absolute;
  inset: .85cqh 0 auto;
  z-index: 1;
  width: 7.2cqh;
  height: 7.2cqh;
  margin: auto;
}

[data-rail="true"]:not([data-theme="standard"]) .time { padding-top: 6.6cqh; gap: 1cqh; }
[data-rail="true"]:not([data-theme="standard"]) .clock {
  font-size: min(29cqw, 7cqh, calc(137cqw / var(--label-length, 1)));
}

.scoreboard[data-rail="true"] .sponsor {
  display: flex;
  flex: none;
  flex-direction: column;
  justify-content: center;
  width: 100%;
  height: 17cqh;
  min-height: 0;
  gap: .8cqh;
  margin: 0;
  padding: 0 4%;
  border: 0;
  border-top: 1px solid var(--sponsor-accent, #ffffff35);
  border-radius: 0;
  background: var(--sponsor-face, var(--time-face));
  box-shadow: none;
}

.scoreboard[data-rail="true"] .sponsor-logo {
  width: 48cqw;
  height: 8cqh;
  padding: 0;
  border-radius: 0;
  background: none;
}

.scoreboard[data-rail="true"] .sponsor-copy { display: block; width: 100%; }
[data-rail="true"] .sponsor-byline { display: none; }
.scoreboard[data-rail="true"] .sponsor-name {
  display: -webkit-box;
  color: #fff;
  font-size: min(13cqw, 3.1cqh, calc(210cqw / var(--label-length, 1)));
  font-weight: 800;
  line-height: 1.17;
  text-align: center;
  text-transform: uppercase;
  letter-spacing: .06em;
}

@container stage (width < 74px) {
  .scoreboard[data-rail="true"] .sponsor:has(.sponsor-logo:not([hidden])) { height: 14cqh; }
  .scoreboard[data-rail="true"] .sponsor-logo { width: 68cqw; height: 12cqh; }
  .scoreboard[data-rail="true"] .sponsor:has(.sponsor-logo:not([hidden])) .sponsor-copy { display: none; }
}

@container stage (min-width: 74px) {
  [data-rail="true"] .period .short-label { display: none; }
  [data-rail="true"] .period .rail-label {
    display: inline;
    font-size: min(12.5cqw, 3.6cqh, calc(125cqw / var(--label-length, 1)));
  }
}

@container stage (min-width: 91px) {
  [data-rail="true"] .team-name .short-label { display: none; }
  [data-rail="true"] .team-name .rail-label {
    display: -webkit-box;
    font-size: min(13cqw, 4.2cqh, calc(248cqw / var(--label-length, 1)));
  }
}
`;
