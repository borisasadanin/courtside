export default `
.scoreboard[data-theme="christmas"] {
  --face: linear-gradient(145deg, #214739, #112922);
  --score-face: #32604e;
  --time-face: #351322;
  --period-face: #5d293e;
  --rule: #5e8174;
  --period-text: #ffe4eb;
  --clock-seconds: #ffd986;
  --accent: #ffdb8f;
  --trim-gradient: linear-gradient(90deg, #951b42, #ffd591 25% 75%, #951b42);
  --motif: polygon(50% 1%, 69% 33%, 61% 33%, 83% 62%, 73% 62%, 98% 88%, 58% 88%, 58% 100%, 42% 100%, 42% 88%, 2% 88%, 27% 62%, 17% 62%, 39% 33%, 31% 33%);
  --motif-face: linear-gradient(135deg, #fff4d7, #f8c66f 58%, #cc7751);
}

.scoreboard[data-theme="newyear"] {
  --face: linear-gradient(135deg, #21324d, #111525 75%);
  --score-face: #36415b;
  --time-face: #121321;
  --period-face: #353149;
  --rule: #8e794b;
  --period-text: #fff1c5;
  --clock-seconds: #ffe299;
  --accent: #ffdc86;
  --trim-gradient: linear-gradient(90deg, #51597e, #ffdd85 35%, #fff1be 63%, #ba8e4a);
  --motif: polygon(50% 0, 56% 35%, 80% 19%, 65% 44%, 100% 50%, 65% 56%, 81% 81%, 56% 65%, 50% 100%, 44% 65%, 19% 81%, 35% 56%, 0 50%, 35% 44%, 19% 19%, 44% 35%);
  --motif-face: radial-gradient(circle, #fff9dc, #ffdc78 45%, #c28540 80%);
}

.scoreboard[data-theme="easter"] {
  --face: linear-gradient(145deg, #443554, #25213a);
  --score-face: #5c4774;
  --time-face: #261f3a;
  --period-face: #4d3c62;
  --rule: #85749f;
  --period-text: #eee2ff;
  --clock-seconds: #ffe6a0;
  --accent: #e6cbff;
  --trim-gradient: linear-gradient(90deg, #a5dc9e, #ead0f7 45% 60%, #f3c87e);
  --motif: ellipse(35% 49% at 50% 50%);
  --motif-face: repeating-linear-gradient(-24deg, #ffe8a4 0 25%, #c7ecaf 25% 42%, #bd99e5 42% 63%);
}

.scoreboard[data-theme="valentine"] {
  --face: linear-gradient(142deg, #542137, #2f1327);
  --score-face: #74304e;
  --time-face: #281324;
  --period-face: #63314d;
  --rule: #a4607b;
  --period-text: #ffe2ee;
  --clock-seconds: #ffc4db;
  --accent: #ffb3cf;
  --trim-gradient: linear-gradient(90deg, #ac3966, #ffb0ce 37%, #ffe0eb 60%, #ca5789);
  --motif: polygon(50% 24%, 68% 12%, 85% 17%, 97% 32%, 97% 51%, 87% 64%, 50% 97%, 13% 64%, 3% 51%, 3% 32%, 15% 17%, 32% 12%);
  --motif-face: linear-gradient(145deg, #ffe8f0, #ff98bb 55%, #ef487c);
}

.scoreboard[data-theme="spring"] {
  --face: linear-gradient(145deg, #19433f, #142d31);
  --score-face: #255c53;
  --time-face: #10292b;
  --period-face: #27514b;
  --rule: #65938a;
  --period-text: #dafdef;
  --clock-seconds: #e9f9a2;
  --accent: #bcf2b5;
  --trim-gradient: linear-gradient(90deg, #449e90, #d8f29c 38%, #a3e7d2 67%, #449e90);
  --motif: polygon(50% 11%, 61% 0, 73% 6%, 78% 23%, 93% 26%, 100% 43%, 93% 58%, 77% 62%, 78% 80%, 68% 95%, 51% 100%, 38% 90%, 36% 73%, 20% 76%, 5% 66%, 0 49%, 11% 35%, 26% 31%, 27% 13%, 38% 5%);
  --motif-face: radial-gradient(circle, #f5c36d 0 22%, #ebffd7 24% 40%, #a8e5ae 73%);
}

.scoreboard[data-theme="autumn"] {
  --face: linear-gradient(142deg, #4a2c24, #2f201c);
  --score-face: #704335;
  --time-face: #301c1a;
  --period-face: #643c2f;
  --rule: #98715c;
  --period-text: #ffecdb;
  --clock-seconds: #ffd98f;
  --accent: #ffbd7f;
  --trim-gradient: linear-gradient(90deg, #a6492e, #ffc482 41%, #e58b51 68%, #87332d);
  --motif: polygon(49% 0%, 62% 33%, 75% 20%, 76% 41%, 100% 37%, 89% 66%, 71% 77%, 90% 83%, 56% 88%, 55% 100%, 47% 100%, 48% 88%, 12% 83%, 29% 77%, 11% 65%, 0% 40%, 24% 44%, 24% 22%, 37% 34%);
  --motif-face: linear-gradient(110deg, #fcb76d, #e87a49 48%, #ffd188 52%, #c35639);
}

.scoreboard[data-theme="halloween"] {
  --face: linear-gradient(142deg, #352a47, #20172c);
  --score-face: #513a68;
  --time-face: #1e1529;
  --period-face: #4b315b;
  --rule: #8c658b;
  --period-text: #f8e6ff;
  --clock-seconds: #ffba76;
  --accent: #ffc089;
  --trim-gradient: linear-gradient(90deg, #714280, #f1a24c 25% 75%, #714280);
  --motif: polygon(0 15%, 23% 33%, 38% 27%, 43% 44%, 43% 23%, 50% 30%, 57% 23%, 57% 44%, 62% 27%, 77% 33%, 100% 15%, 92% 60%, 83% 52%, 73% 57%, 64% 72%, 58% 65%, 50% 87%, 42% 65%, 36% 72%, 27% 57%, 17% 52%, 8% 60%);
  --motif-face: linear-gradient(145deg, #ffe6ae, #ff9b55 60%, #b55e5f);
}

.trim, .team-ornament { display: none; }

[data-theme]:not([data-theme="standard"]) .board {
  padding-top: .56em;
}

[data-theme]:not([data-theme="standard"]) .trim,
[data-large="true"] .trim {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: .18em;
  position: absolute;
  inset: 0 0 auto;
  height: .56em;
  overflow: hidden;
  background:
    repeating-linear-gradient(115deg, transparent 0 .3em, #ffffff1c .3em .37em),
    var(--trim-gradient);
}

[data-theme]:not([data-theme="standard"]) .trim i {
  width: .54em;
  height: .54em;
  clip-path: var(--motif);
  background: var(--time-face);
}

[data-large="true"][data-theme] .board { padding-top: 1.02em; }

[data-large="true"][data-theme] .trim {
  height: 1.02em;
  background:
    repeating-linear-gradient(118deg, transparent 0 .36em, #ffffff14 .36em .39em),
    linear-gradient(90deg, #0009, transparent 34% 66%, #0009),
    var(--time-face);
  border-bottom: 1px solid var(--rule);
}

[data-large="true"] .trim::before,
[data-large="true"] .trim::after {
  width: 20%;
  height: 1px;
  background: var(--trim-gradient);
  content: "";
}

[data-large="true"][data-theme]:not([data-theme="standard"]) .trim i {
  width: .85em;
  height: .85em;
  background: var(--motif-face);
}

[data-large="true"] .trim i:first-of-type,
[data-large="true"] .trim i:last-of-type {
  transform: scale(.64);
}
[data-large="true"]:not([data-theme="standard"]) .team-ornament {
  position: absolute;
  top: .26em;
  left: .46em;
  display: block;
  width: 2.6em;
  height: 2.6em;
  clip-path: var(--motif);
  background: var(--motif-face);
  opacity: .44;
  transform: rotate(-14deg);
}

[data-large="true"]:not([data-theme="standard"]) .opponent .team-ornament {
  right: .46em;
  left: auto;
  transform: rotate(14deg);
}

[data-large="true"] .team > :not(.team-ornament) {
  position: relative;
}

@container stage (max-width: 500px) {
  [data-large="true"]:not([data-theme="standard"]) .team-ornament {
    width: 2.05em;
    height: 2.05em;
    opacity: .4;
  }
}
`;
