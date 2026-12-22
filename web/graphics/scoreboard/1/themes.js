export default `
.scoreboard[data-theme="christmas"] {
  --face: linear-gradient(#0c5549, #053732);
  --scene: radial-gradient(ellipse at 50% 130%, #139579, #00483e 63%, #002e30);
  --score-face: #b01531;
  --time-face: #80102a;
  --period-face: #590c1a;
  --accent: #ffdf95;
  --rule: #eec477;
  --edge: repeating-linear-gradient(125deg, #fff6e0 0 7px, #cc1b3d 7px 14px);
}

.scoreboard[data-theme="newyear"] {
  --face: linear-gradient(115deg,#191744,#090921);
  --scene: radial-gradient(ellipse at 50% 115%,#534089,#24205c 50%,#080923);
  --score-face: linear-gradient(165deg,#fff6ce,#f4bc52);
  --score-ink: #17132d;
  --time-face: #11102c;
  --period-face: #383059;
  --rule: #ffd073;
  --accent: #ffe49e;
  --edge: linear-gradient(90deg,#b58131,#fff7ce,#dda846,#fff7ce,#b58131);
  --corners: .12em;
}

.scoreboard[data-theme="easter"] {
  --face: linear-gradient(110deg,#573774,#855bb2);
  --scene: linear-gradient(#fff6b5,#fff1ce 57%,#fedbbb);
  --name-ink: #50295f;
  --score-face: #7843a3;
  --time-face: #5a307e;
  --period-face: #824da1;
  --rule: #f2cf72;
  --accent: #fff1a0;
  --edge: repeating-linear-gradient(65deg,#ffd960 0 9px,#ffa2bb 9px 18px,#b3f3c5 18px 27px);
  --corners: 1.15em;
  --score-corners: 1em;
}

.scoreboard[data-theme="valentine"] {
  --face: linear-gradient(110deg,#a11448,#650837);
  --scene: radial-gradient(ellipse at 50% 10%,#c12057,#840832 65%,#520327);
  --score-face: #ffdfeb;
  --score-ink: #9e0a40;
  --time-face: #69082d;
  --period-face: #981144;
  --rule: #ff94b4;
  --accent: #ffd2de;
  --edge: linear-gradient(90deg,#ff3162,#ffa4ba,#ff3267);
  --corners: 1em;
  --score-corners: .5em .5em .2em .2em;
}

.scoreboard[data-theme="spring"] {
  --face: linear-gradient(110deg,#095847,#137443);
  --scene: linear-gradient(#76d7f8,#e2f9e3 75%);
  --name-ink: #073e3e;
  --score-face: #06604b;
  --time-face: #094835;
  --period-face: #166049;
  --rule: #a9d979;
  --accent: #f7f697;
  --edge: linear-gradient(90deg,#d6ee61,#66da8e,#dbfa88);
  --corners: 1.5em .38em;
  --score-corners: .65em .15em;
}

.scoreboard[data-theme="summer"] {
  --face: linear-gradient(110deg,#075976,#087c8b);
  --scene: linear-gradient(#67ccea,#dcf7f3 65%,#f8dd91);
  --name-ink: #073e4c;
  --score-face: #075c72;
  --time-face: #06485d;
  --period-face: #08657a;
  --rule: #f6cf67;
  --accent: #fff0aa;
  --edge: linear-gradient(90deg,#ffcc4d,#fff0a7,#49c8d1);
  --corners: .8em;
}

.scoreboard[data-theme="autumn"] {
  --face: linear-gradient(115deg,#763420,#512119);
  --scene: linear-gradient(#ffe9b3,#ffbf69 76%,#f78034);
  --name-ink: #592212;
  --score-face: #82341a;
  --time-face: #4f1f16;
  --period-face: #773220;
  --rule: #e98034;
  --accent: #ffe4a7;
  --edge: linear-gradient(90deg,#e6941c,#e6521c,#ffca59);
  --corners: .22em .92em;
}

.scoreboard[data-theme="halloween"] {
  --face: linear-gradient(110deg,#201331,#491956);
  --scene: radial-gradient(ellipse at 50% 110%,#d94960,#682477 53%,#240f43);
  --score-face: #ff941e;
  --score-ink: #22102d;
  --time-face: #190e27;
  --period-face: #50205b;
  --rule: #e88930;
  --accent: #ffc16f;
  --edge: repeating-linear-gradient(120deg,#ff9228 0 12px,#3c1556 12px 24px);
  --corners: .25em;
  --score-corners: .1em;
}

.season-art { display: none; }
.season-art svg { display: block; width: 100%; height: 100%; }
[data-theme]:not([data-theme="standard"]) .season-art { display: block; }
[data-theme]:not([data-theme="standard"]) .score {
  color: var(--score-ink, #fff);
  background: var(--score-face);
}
[data-theme]:not([data-theme="standard"]) .sponsor {
  background: var(--time-face);
  color: #fff;
  border-color: var(--rule);
  border-left-color: var(--sponsor-accent, var(--rule));
}

/* Use one legible badge in the corner graphic instead of shrinking the scene. */
[data-large="false"]:not([data-theme="standard"]) .board {
  padding-top: .29em;
  min-height: 2.75em;
}
[data-large="false"]:not([data-theme="standard"]) .board::before {
  position: absolute;
  inset: 0 0 auto;
  height: .29em;
  background: var(--edge);
  content: "";
}
[data-large="false"] .season-art {
  align-self: center;
  flex: none;
  margin: 0 .24em;
  width: 1.88em;
  height: 1.88em;
}
[data-large="false"]:not([data-theme="standard"]) .team {
  width: 7.35em;
  gap: .22em;
  padding-left: .27em;
}
@container scoreboard (max-width: 287px) {
  [data-large="false"]:not([data-theme="standard"]) .team { width: 5.65em; }
}
@container scoreboard (max-width: 251px) {
  [data-large="false"][data-theme] .season-art { display: none; }
}

/* The score and the period remain live HTML over the illustrated backdrop. */
[data-large="true"]:not([data-theme="standard"]) .board {
  background: var(--scene);
  border-radius: var(--corners, .48em);
  min-height: 8.65em;
  padding: .6em 15% .4em;
  gap: .3em 1em;
}
[data-large="true"] .season-art {
  position: absolute;
  inset: 0;
}
[data-large="true"]:not([data-theme="standard"]) .team {
  background: none;
  box-shadow: none;
  padding: .16em 0;
  justify-content: center;
  gap: .26em;
  color: var(--name-ink, white);
}
[data-large="true"]:not([data-theme="standard"]) .team::before { display: none; }
[data-large="true"]:not([data-theme="standard"]) .team-name {
  font-size: .86em;
  font-weight: 800;
  line-height: 1.09;
}
[data-large="true"]:not([data-theme="standard"]) .score {
  border-radius: var(--score-corners, .16em);
  font-size: 2.16em;
  box-shadow: inset 0 .05em #fff3, 0 .07em .11em #20031e36;
}
[data-large="true"]:not([data-theme="standard"]) .time {
  position: relative;
  justify-self: center;
  align-self: end;
  padding: .18em .67em;
  border: 1px solid var(--rule);
  border-radius: 2em;
}
[data-large="true"]:not([data-theme="standard"]) .period {
  background: none;
  padding: .12em;
}
[data-large="true"].long-names:not([data-theme="standard"]) .team-name { font-size: .79em; }
[data-large="true"].long-names:not([data-theme="standard"]) .board {
  padding-block: .35em;
  gap: .1em .9em;
}
[data-large="true"].long-names:not([data-theme="standard"]) .team { gap: .12em; }
[data-large="true"]:not([data-theme="standard"]) .board:not(:has(.team-logo:not([hidden]))) .team {
  padding-top: 1.35em;
}

/* Preserve the neutral header on Standard. */
[data-large="true"][data-theme="standard"] .board { padding-top: 1.02em; }
[data-large="true"][data-theme="standard"] .board::before {
  position: absolute;
  inset: 0 0 auto;
  height: 1.02em;
  background:
    var(--trim-gradient) center / 40% 1px no-repeat,
    repeating-linear-gradient(118deg, transparent 0 .36em, #ffffff14 .36em .39em),
    linear-gradient(90deg, #0009, transparent 34% 66%, #0009),
    var(--time-face);
  content: "";
}
`;
