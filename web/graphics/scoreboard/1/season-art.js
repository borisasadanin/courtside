// Hand-drawn scenery in the graphic's own coordinate space. The middle
// stays clear for live data. No team or sponsor strings enter this markup.
const place = (shape, x, y, scale = 1, angle = 0) =>
  `<g transform="translate(${x} ${y}) rotate(${angle}) scale(${scale})">${shape}</g>`;
// Keep placement on its own group so CSS transforms never replace it.
const moving = (effect, art, offset = 0) =>
  `<g class="motion ${effect}" style="animation-delay:-${offset}s">${art}</g>`;
const repeat = (n, draw) => Array.from({ length: n }, (_, i) => draw(i)).join("");
const dot = (x, y, r, fill) => `<circle cx="${x}" cy="${y}" r="${r}" fill="${fill}"/>`;
const path = (d, fill) => `<path d="${d}" fill="${fill}"/>`;
const sparkle = path("M0-12Q1-1 10 0Q1 1 0 12Q-1 1-10 0Q-1-1 0-12", "#fff5c7");
const glints = (points) => points.map(([x,y,s],i) => place(moving("glint", sparkle, i*.73),x,y,s)).join("");
const star = path("M0-17L5-6 17-5 8 4 10 16 0 10-10 16-8 4-17-5-5-6Z", "#ffe087");
const tree = `
  <path fill="#082f32" d="M-6-10h12v34H-6z"/>
  <path fill="#148367" d="M0-126L-32-64h12l-23 38h16l-27 39Q0 25 54 13L27-26h16L20-64h12Z"/>
  <path fill="#00534d" d="M0-126L32-64H20l23 38H27l27 39Q28 20 0 19Z"/>
  <path fill="#fff9eb" d="M0-126L-25-78l18-9 9 7 10-8 12 9ZM-35-39l19-7 15 6 12-8 24 9-10-16-12 1-13 6-15-5-11 1ZM-54 13Q0 32 54 13L44-1Q2 16-44-1Z"/>
  ${place(star,0,-126,.93)}
  ${[[-12,-66],[21,-29],[-27,-10],[9,0],[6,-97]].map(([x,y],i)=>dot(x,y,5,i%2 ? "#ffcd48" : "#ff4960")).join("")}`;
const ornament = (x, y, r, color) => `
  <path d="M${x} 0V${y}" stroke="#ffe5a3" stroke-width="2"/>
  ${place(`<rect x="-9" y="-41" width="18" height="12" rx="3" fill="#ffdc7e"/>
    ${dot(0,0,33,color)}
    <path d="M-30-9l10 9 10-9L0 0l10-9 10 9 10-9M-30 4l10 9 10-9L0 13l10-9 10 9 10-9" fill="none" stroke="#fff2ca" stroke-width="4"/>
    ${dot(-12,-18,6,"#ffffff88")}`,x,y,r/33)}`;
const firework = (color, tips) => `
  <g stroke-linecap="round" fill="none">
  ${repeat(18, i => `<g transform="rotate(${20*i})">
    <path stroke="${color}" stroke-width="3.5" d="M0-13V-${i%2 ? 40 : 60}"/>
    ${dot(0,i%2 ? -52 : -72,3.6,tips)}</g>`)}
  </g>${place(sparkle,0,0,1.6)}`;
const egg = (base, stripe, accent) => `
  ${path("M0-54C-26-54-43-9-43 14C-43 67 43 67 43 14C43-9 26-54 0-54Z",base)}
  ${path("M-39-9Q0 3 39-9L43 12Q0 25-43 12Z",stripe)}
  <path d="M-39 2l10 8 10-5 10 8L1 7l10 6 10-9 9 5 9-8" stroke="${accent}" stroke-width="5" fill="none"/>
  ${[-21,0,21].map(x=>dot(x,-20,5,accent) + dot(x,30,5,stripe)).join("")}
  <path d="M-27-15Q-23-30-12-37" stroke="white" stroke-width="6" stroke-linecap="round" opacity=".55" fill="none"/>`;
const bunny = `
  <g fill="#fffdf6" stroke="#cbb4e5" stroke-width="2">
    <ellipse cx="-22" cy="-51" rx="13" ry="44" transform="rotate(-12 -22 -51)"/>
    <ellipse cx="19" cy="-52" rx="13" ry="46" transform="rotate(10 19 -52)"/>
    <ellipse cx="0" cy="0" rx="46" ry="40"/>
  </g>
  <path stroke="#ffabc2" stroke-width="10" stroke-linecap="round" d="M-29-79l8 36m46-38-7 37"/>
  ${dot(-17,-4,4,"#382047")}${dot(17,-4,4,"#382047")}${dot(-28,8,6,"#ffc3cb")}${dot(28,8,6,"#ffc3cb")}
  <path d="M-5 4h10l-5 6Z" fill="#c8557a"/><path d="M-9 12q5 5 9-2 4 7 9 2" stroke="#50324f" stroke-width="2" fill="none"/>`;
const heart = (color) => `
  ${path("M0 46C-9 37-52 10-52-18C-52-48-15-56 0-32C15-56 52-48 52-18C52 10 9 37 0 46Z",color)}
  <path d="M-39-17Q-37-32-24-32" fill="none" stroke="#fff" opacity=".65" stroke-width="7" stroke-linecap="round"/>`;
const blossom = (color, center) => `
  ${repeat(7,i=>`<ellipse rx="13" ry="23" cy="-21" fill="${color}" transform="rotate(${i*360/7})"/>`)}
  ${dot(0,0,15,center)}${dot(-4,-4,5,"#fff4a3")}`;
const leaf = (fill, vein) => `
  ${path("M0-70L14-42 26-50 21-11 44-34 44-20 67-23 56 1 67 7 30 29 34 41 2 36-2 36-34 41-30 29-67 7-56 1-67-23-44-20-44-34-21-11-26-50-14-42Z",fill)}
  <path d="M0 65V-43M0 20L-41-7M0 20L41-7" fill="none" stroke="${vein}" stroke-width="4" stroke-linecap="round"/>`;
const pumpkin = `
  <path fill="#94ac51" d="M-5-26q6-26 22-26l-2 10q-10 1-8 16Z"/>
  <ellipse cy="6" rx="55" ry="39" fill="#df4c0b"/>
  <ellipse cy="6" rx="41" ry="41" fill="#ff8314"/>
  <ellipse cy="6" rx="22" ry="41" fill="#ffa722"/>
  ${path("M-34-13l25 9-21 6ZM34-13L9-4 30 2ZM-5 7L0-1 5 7ZM-36 9l15 8 2-5 12 5v5H7v-5l12-5 2 5 15-8Q0 60-36 9Z","#301435")}`;
const bat = path("M-54-18Q-34-28-8-6L-7-17 0-11 7-17 8-6Q34-28 54-18Q36-9 41 5Q22-4 19 11Q6 6 0 22Q-6 6-19 11Q-22-4-41 5Q-36-9-54-18Z","#140e27");
const icons = {
  christmas: place(tree,0,29,.52), newyear: place(firework("#ffcc53","#fff5af"),0,0,.55),
  easter: place(egg("#ffdb54","#e94c90","#8642c5"),0,0,.73,-15),
  valentine: place(heart("#ff487a"),0,0,.76,-9), spring: place(blossom("#fff","#f8b624"),0,0,.87),
  summer: place(blossom("#ffcf3c","#f58222"),0,0,.87),
  autumn: place(leaf("#ff9c27","#9a3718"),0,0,.59,21), halloween: place(pumpkin,0,1,.75),
};

// Tile each snowfall layer vertically for a seamless loop.
const snow = (layer) => {
  const flakes = repeat(17, i => dot((i*149+layer*53)%800, (i*71+layer*137)%320, 1.6+layer*.8, "#ffffffac"));
  return moving("snow snow-" + layer, flakes + place(flakes, 0, -320), layer*3);
};

const scenes = {
  christmas: () => `
    ${repeat(3, snow)}
    ${ornament(44,63,29,"#d22343")}${ornament(101,30,16,"#efae20")}
    ${ornament(755,77,33,"#d22343")}${ornament(696,32,19,"#ffc449")}
    ${path("M0 238Q146 253 225 303Q488 326 800 232V320H0Z","#9cd8d8")}
    ${place(tree,103,275,.64)}${place(tree,35,260,1.1)}
    ${place(tree,701,276,.60)}${place(tree,763,261,1.02)}
    ${path("M0 265Q92 271 205 306Q442 337 640 297L800 264V320H0Z","#f4ffff")}
    ${glints([[135,78,.9],[655,87,.8],[400,52,1.4],[385,32,.6],[417,34,.6]])}`,
  newyear: () => `
    ${place(moving("burst", firework("#ffcb65","#fff2b1"), 0.0),44,73,.93)}
    ${place(moving("burst", firework("#ff8faa","#ffc76a"), 0.67),100,15,.48)}
    ${place(moving("burst", firework("#ffcd69","#fff5cf"), 1.34),758,72,.93)}
    ${place(moving("burst", firework("#88bbff","#eddcff"), 2.01),701,17,.48)}
    ${place(moving("burst", firework("#ffd07e","#fff4aa"), 2.68),400,25,.5)}
    ${repeat(37,i=>{
      const x = i*22, h = 25 + (i*37)%48 + (i<4 || i>32 ? 44 : 0);
      return `<g transform="translate(${x} ${320-h})"><rect width="21" height="${h}" fill="#090d20"/>
        ${repeat(Math.floor(h/10),j=>`<path stroke="${(i+j)%3?"#efbe66":"#655fa0"}" stroke-width="3" d="M4 ${7+j*10}h4m5 0h4"/>`)}</g>`;
    })}
    ${glints([[80,193,1],[124,170,.7],[679,178,.7],[745,194,1.1],[397,166,.8]])}`,
  easter: () => `
    ${path("M0 170Q140 289 400 279Q635 292 800 151V320H0Z","#b8cf85")}
    ${path("M0 255Q146 212 306 312L800 221V320H0Z","#86be81")}
    ${place(moving("peek", bunny, 0),57,182,1.01,-9)}
    ${place(moving("wobble", egg("#ffdc69","#e14e89","#95409a"), 0.0),53,259,.96,-17)}
    ${place(moving("wobble", egg("#fbb0d1","#904cc1","#fff8bf"), 0.83),117,282,.69,15)}
    ${place(moving("wobble", egg("#ffc65e","#ce4586","#8a3f8c"), 1.66),757,204,1.12,16)}
    ${place(moving("wobble", egg("#b794ff","#ffef97","#fff"), 2.49),696,265,.88,-18)}
    ${place(moving("wobble", egg("#ff9dc1","#e74982","#fff485"), 3.32),774,283,.69,20)}
    ${place(blossom("#fff","#fbad38"),33,34,.57)}${place(blossom("#fff","#f39e4d"),751,55,.75)}
    ${place(blossom("#fff","#fdba52"),398,45,.54)}`,
  valentine: () => `
    <path d="M0 211Q86 284 273 308T800 184V320H0Z" fill="#ec4170"/>
    <path d="M0 244Q110 295 249 317M551 317Q687 289 800 221" stroke="#ffc0bc" fill="none" stroke-width="4"/>
    ${place(moving("pulse", heart("#ff92b4"), 0.0),45,67,.88,-18)}${place(moving("pulse", heart("#ff4476"), 0.31),105,24,.37,15)}
    ${place(moving("pulse", heart("#ff3967"), 0.62),45,218,1.12,-14)}${place(moving("pulse", heart("#ffc3ca"), 0.93),108,263,.62,13)}
    ${place(moving("pulse", heart("#ff457e"), 1.24),750,61,.82,18)}${place(moving("pulse", heart("#ffc8d3"), 1.55),695,27,.33,-4)}
    ${place(moving("pulse", heart("#ffacc5"), 1.86),755,208,1.2,17)}${place(moving("pulse", heart("#f33060"), 2.17),699,253,.66,-12)}
    ${place(moving("pulse", heart("#ffebd9"), 2.48),400,61,.56)}${glints([[88,136,1],[712,133,1],[368,38,.63],[436,61,.62]])}`,
  spring: () => `
    ${dot(61,49,64,"#fff6ae")}${dot(61,49,46,"#ffc83f")}
    ${moving("cloud", path("M650 64Q656 41 687 45C702 6 762 8 768 41Q793 38 804 64Z","#ffffffde"), 0)}
    ${path("M0 194Q176 209 294 304Q545 276 800 148V320H0Z","#8aca61")}
    ${path("M0 246Q307 322 467 288T800 222V320H0Z","#298e68")}
    ${[[-1,235,1.03],[76,184,.76],[111,272,.81],[38,294,.73],[675,279,.62],[731,235,1.07],[786,163,.74],[796,282,.93]].map(([x,y,s],i)=>
      place(moving("bloom", blossom(["#fffdf0","#ff93bf","#ffe67e"][i%3],"#f4a126"), i*.44),x,y,s,i*17)).join("")}
    ${place(blossom("#fff","#ffa41c"),400,55,.65)}`,
  summer: () => `
    ${dot(72,65,53,"#ffd054")}${dot(72,65,42,"#ffb923")}
    ${path("M0 210Q160 178 330 216T800 200V320H0Z","#39b9c5")}
    ${path("M0 264Q170 240 340 275T800 252V320H0Z","#f3d489")}
    ${place(moving("glint", sparkle),690,72,1.5)}${glints([[132,88,1],[730,140,1],[400,45,.8]])}`,
  autumn: () => `
    ${path("M0 125C110 301 285 255 393 309Q639 280 800 162V320H0Z","#b8421f")}
    ${path("M0 229Q132 320 375 320H0ZM800 251Q665 306 468 320H800Z","#6e251a")}
    ${[[29,41,1.04,44],[119,19,.48,70],[53,164,.69,-28],[73,268,1.05,22],[160,299,.51,64],
        [760,49,1.05,-15],[659,11,.49,-54],[756,165,.62,26],[690,265,.75,-30],[786,288,.9,9],[400,49,.43,19]]
      .map(([x,y,s,r],i)=>place(moving("rustle", leaf(["#d44519","#ffae16","#e36c0c"][i%3],"#7d311f"),i*.41),x,y,s,r)).join("")}
    ${[55,730,86,767].map((x,i)=>moving("fall", place(leaf(i%2 ? "#eb7413" : "#c73812","#80261d"),x,0,.31),i*1.25)).join("")}`,
  halloween: () => `
    ${dot(66,68,60,"#ffd46335")}${dot(66,68,46,"#ffe7a2")}${place(moving("flight", moving("flap", bat), 0.0),71,72,.85,-14)}
    ${place(moving("flight", moving("flap", bat), 0.75),124,36,.43,14)}${place(moving("flight", moving("flap", bat), 1.5),678,41,.5,-9)}${place(moving("flight", moving("flap", bat), 2.25),400,48,.78,7)}
    ${path("M0 216Q138 279 423 300Q583 268 800 201V320H0Z","#160e29")}
    ${path("M682 255L702 151 689 151 732 75 739 150 731 150 731 164 758 152 755 118 742 118 766 40 792 112 781 113 793 235Z","#160e29")}
    <path d="M714 158l-2 16m12-17-2 16m44-60 1 16m8-16 1 16m-20 54 2 15m9-17 2 15" stroke="#ffb636" stroke-width="6"/>
    ${place(pumpkin,65,235,1.19,-8)}${place(pumpkin,137,277,.59,7)}
    ${place(pumpkin,744,262,.95,10)}${glints([[165,59,.63],[632,22,.8],[633,171,.55]])}`,
};

export function seasonArt(theme, large) {
  if (theme === "standard") return "";
  const box = large ? "0 0 800 320" : "-44 -44 88 88";
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${box}" preserveAspectRatio="${large ? "none" : "xMidYMid meet"}">${large ? scenes[theme]() : icons[theme]}</svg>`;
}
