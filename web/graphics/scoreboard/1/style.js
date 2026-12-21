import themes from "./themes.js";
import motion from "./motion.js";
import rail from "./rail.js";

export default `
:host {
  display: block;
  position: absolute;
  inset: 0 0 var(--score-clearance, 0px);
  width: 100%;
  overflow: hidden;
  container: stage / size;
  pointer-events: none;
  text-align: left;
}

* { box-sizing: border-box; }
[hidden] { display: none !important; }
.rail-label { display: none; }

.scoreboard {
  --inset: clamp(8px, 1.15cqw, 21px);
  --face: linear-gradient(180deg, #1d2836, #111825);
  --score-face: #28364a;
  --time-face: #0d1623;
  --period-face: #253347;
  --rule: #414d60;
  --period-text: #d7e1ed;
  --clock-seconds: #ffd77d;
  --accent: #adcae9;
  --trim-gradient: linear-gradient(90deg, #354e6a, #c1ddf5, #354e6a);
  --panel-shadow: 0 .2em .65em #0008;
  position: absolute;
  bottom: 8px;
  left: 8px;
  bottom: var(--inset);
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
  100% { background: var(--score-face); color: var(--score-ink, #fff); }
}

@media (prefers-reduced-motion: reduce) {
  .score.is-new { animation: none; }
}

@container stage (max-width: 379px) or (max-height: 140px) {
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

.scoreboard[data-large="true"] {
  width: min(62%, 27em);
  /* Wrapped player controls can leave less than 100px of picture height. */
  font-size: clamp(min(11px, 7.5cqh), min(2.9cqw, 5.2cqh), 49px);
}

/* Allow four or more lines without losing the sponsor below the frame. */
.scoreboard[data-large="true"].long-names {
  width: min(max(62%, 25em), 100% - 2 * var(--inset));
  font-size: clamp(min(10px, 6cqh), min(2.55cqw, 4.5cqh), 44px);
}

[data-large="true"] .frame {
  width: 100%;
  filter: drop-shadow(0 .45em 1.1em #0008);
}

[data-large="true"] .board {
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
  gap: 1px;
  width: 100%;
  padding: 0;
  border-radius: .48em;
  background: var(--time-face);
  box-shadow: none;
}

[data-large="true"] .team {
  position: relative;
  display: flex;
  flex-direction: column;
  align-items: center;
  width: auto;
  gap: .19em;
  margin: 0;
  padding: .5em .3em .25em;
  border: 0;
  background:
    radial-gradient(ellipse at 50% 0%, color-mix(in srgb, var(--team-color) 28%, transparent), transparent 77%),
    var(--face);
  box-shadow: inset 0 1px #ffffff14;
}

[data-large="true"] .team::before {
  position: absolute;
  inset: 0 12% auto;
  height: 2px;
  background: linear-gradient(90deg, transparent, var(--team-color) 25% 75%, transparent);
  content: "";
}

[data-large="true"] .team-logo {
  display: block;
  width: 1.85em;
  height: 1.62em;
  filter: drop-shadow(0 2px 3px #0007);
}

[data-large="true"] .board:has(.team-logo:not([hidden])) .team:has(.team-logo[hidden])::after {
  order: -1;
  height: 1.62em;
  content: "";
}

[data-large="true"] .team-name {
  flex: none;
  width: 100%;
  font-size: .88em;
  line-height: 1.12;
  text-align: center;
  text-wrap: balance;
  white-space: normal;
  overflow-wrap: anywhere;
}

[data-large="true"] .score {
  align-self: center;
  width: auto;
  min-width: 2.08em;
  margin: auto 0 0;
  padding: .02em .14em .07em;
  border-radius: .14em;
  background: linear-gradient(180deg, #ffffff0c, transparent), var(--score-face);
  box-shadow: inset 0 1px #fff2;
  font-size: 2em;
  font-weight: 875;
  line-height: 1;
}

[data-large="true"] .time {
  grid-column: 1 / -1;
  justify-content: center;
  min-height: 1.6em;
  margin: 0;
  padding: .16em .4em;
  border: 0;
  border-top: 1px solid var(--rule);
}

[data-large="true"] .period {
  color: var(--accent);
  font-size: .69em;
  letter-spacing: .08em;
  text-transform: uppercase;
}

[data-large="true"] .clock {
  min-width: 0;
  font-size: .81em;
}

[data-large="true"] .sponsor {
  justify-content: center;
  width: 100%;
  min-height: 1.55em;
  margin-top: .16em;
  padding: .19em .45em;
  background: var(--time-face);
  box-shadow: none;
}

[data-large="true"] .sponsor-logo {
  width: 1.44em;
  height: 1.13em;
}

[data-large="true"] .sponsor-copy {
  display: flex;
  align-items: baseline;
  gap: .36em;
  font-size: .72em;
}

[data-large="true"] .sponsor-name { font-size: 1em; }

@container stage (max-width: 500px) {
  [data-large="true"] .sponsor-copy {
    display: grid;
    gap: .17em;
  }
}

${themes}
${motion}
${rail}
`;
