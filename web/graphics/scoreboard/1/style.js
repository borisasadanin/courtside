export default `
:host {
  display: block;
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  overflow: hidden;
  container: stage / size;
  pointer-events: none;
  text-align: left;
}

* { box-sizing: border-box; }
[hidden] { display: none !important; }

.scoreboard {
  --inset: clamp(8px, 1.15cqw, 21px);
  --face: linear-gradient(180deg, #1d2836, #111825);
  --score-face: #28364a;
  --time-face: #0d1623;
  --period-face: #253347;
  --rule: #414d60;
  --period-text: #d7e1ed;
  --clock-seconds: #ffd77d;
  --panel-shadow: 0 .2em .65em #0008;
  position: absolute;
  top: 8px;
  left: 8px;
  top: var(--inset);
  left: var(--inset);
  width: calc(100% - 16px);
  width: calc(100% - 2 * var(--inset) - var(--corner-clearance, 0px));
  container: scoreboard / inline-size;
  font: 700 13px/1 system-ui, sans-serif;
  font-size: clamp(13px, 2.1cqw, 35px);
  font-variant-numeric: lining-nums tabular-nums;
  color: #fff;
  white-space: nowrap;
}

.frame {
  width: max-content;
  max-width: 100%;
}

.board {
  position: relative;
  display: flex;
  width: max-content;
  max-width: 100%;
  overflow: hidden;
  align-items: stretch;
  min-height: 2.48em;
  background: var(--face);
  border: 1px solid var(--rule);
  border-radius: .37em;
  box-shadow: var(--panel-shadow);
}

.team {
  display: flex;
  align-items: center;
  width: 8.5em;
  min-width: 0;
  gap: .32em;
  padding-left: .42em;
  border-left: .22em solid var(--team-color, #5c718c);
}

.team-logo {
  display: block;
  flex: none;
  width: 1.18em;
  height: 1.18em;
  object-fit: contain;
}

.team-name {
  flex: 1 1 auto;
  min-width: 0;
  overflow: hidden;
  font-size: .84em;
  font-weight: 750;
  letter-spacing: .01em;
  text-overflow: ellipsis;
}

.score {
  display: grid;
  place-items: center;
  align-self: stretch;
  flex: none;
  width: 1.96em;
  margin-block: .15em;
  border-radius: .15em;
  background: var(--score-face);
  font-size: 1.34em;
  font-weight: 820;
  letter-spacing: -.04em;
}

.team + .team { margin-left: .2em; }

.time {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  flex: none;
  gap: .35em;
  margin-left: .2em;
  padding: 0 .43em;
  border-left: 1px solid var(--rule);
  background: var(--time-face);
}

.period {
  padding: .28em .3em;
  border-radius: .22em;
  background: var(--period-face);
  color: var(--period-text);
  font-size: .71em;
  font-weight: 760;
}

.clock {
  min-width: 4.4ch;
  text-align: right;
  font-weight: 800;
  letter-spacing: -.025em;
}

.clock.seconds { color: var(--clock-seconds); }

.scoreboard[data-theme="christmas"] {
  --face: linear-gradient(155deg, #193d35, #122825);
  --score-face: #294a41;
  --time-face: #3b1928;
  --period-face: #623146;
  --rule: #55746b;
  --period-text: #ffe3eb;
  --clock-seconds: #ffdb91;
}

.scoreboard[data-theme="easter"] {
  --face: linear-gradient(155deg, #33294f, #201a38);
  --score-face: #493a65;
  --time-face: #25213e;
  --period-face: #51436b;
  --rule: #655b80;
  --period-text: #ece3ff;
  --clock-seconds: #f7e39b;
}

.board::after {
  position: absolute;
  z-index: 1;
  inset: 0 0 auto;
  height: .22em;
  pointer-events: none;
}

[data-theme="christmas"] .board::after {
  content: "";
  background:
    radial-gradient(ellipse at 18% 0, #f2ffff 0 66%, transparent 72%) 0 0 / 1.75em 79% repeat-x,
    radial-gradient(ellipse at 74% 0, #b6e6df 0 60%, transparent 68%) 0 0 / 2.4em 100% repeat-x;
}

[data-theme="easter"] .board::after {
  content: "";
  background: linear-gradient(90deg, #bfe493 0 33%, #e0bcfa 33% 66%, #f4d790 66%);
  clip-path: polygon(0 0, 100% 0, 100% 65%, 74% 65%, 73% 100%, 64% 65%,
    44% 65%, 43% 100%, 32% 65%, 12% 65%, 11% 100%, 0 65%);
}

.sponsor {
  display: flex;
  align-items: center;
  justify-content: flex-start;
  gap: .53em;
  width: max(100%, 15.7em);
  max-width: 100%;
  min-height: 2.03em;
  padding: .28em .58em;
  margin-top: .23em;
  border: 1px solid var(--rule);
  border-left: .22em solid var(--sponsor-accent, var(--rule));
  border-radius: .26em;
  background: var(--face);
  box-shadow: var(--panel-shadow);
  color: #fff;
}

.sponsor-logo {
  flex: none;
  display: block;
  width: 1.65em;
  height: 1.35em;
  padding: .1em;
  border-radius: .16em;
  object-fit: contain;
  background: #fff;
}

.sponsor-copy {
  display: flex;
  align-items: baseline;
  gap: .38em;
  min-width: 0;
  font-size: .77em;
}

.sponsor-byline { color: var(--period-text); font-weight: 550; }
.sponsor-name { overflow: hidden; text-overflow: ellipsis; }

.sponsor[data-variant="premium"] {
  width: max(100%, 17em);
  min-height: 2.45em;
  border-left-width: .35em;
  background: linear-gradient(113deg, #ffffff13, transparent 62%), var(--face);
  box-shadow: inset 0 1px #ffffff24, var(--panel-shadow);
}

.sponsor[data-variant="premium"] .sponsor-logo {
  width: 2.05em;
  height: 1.67em;
}

.sponsor[data-variant="premium"] .sponsor-copy {
  display: grid;
  gap: .17em;
}

.sponsor[data-variant="premium"] .sponsor-name {
  font-size: 1.24em;
  font-weight: 800;
}

.score.is-new { animation: point-scored 830ms ease-out; }

@keyframes point-scored {
  0%, 20% { background: #fff; color: #141c27; }
  100% { background: var(--score-face); color: #fff; }
}

@media (prefers-reduced-motion: reduce) {
  .score.is-new { animation: none; }
}

@container stage (max-width: 379px) or (max-height: 140px) {
  .board::after { display: none; }
  .sponsor-copy { display: grid; gap: .17em; }
}

@container stage (max-width: 279px) or (max-height: 105px) {
  .sponsor { display: none; }
}

@container scoreboard (max-width: 287px) {
  .team { width: 6.75em; gap: .16em; }
  .team-name { font-size: .78em; }
  .team-logo { display: none; }
  .sponsor-copy { display: grid; gap: .17em; }
}

@container scoreboard (max-width: 235px) {
  .team { width: 5.6em; }
  .time { gap: .23em; padding-inline: .24em; }
}
`;
