// The SVG artwork is separate from scores, labels and sponsor impressions.
// Leave the complete static illustration visible when motion is disabled.
export default `
.fall { opacity: 0; }
@media (prefers-reduced-motion: no-preference) {
  .in-motion[data-theme="standard"] .board::after {
    content: "";
    position: absolute;
    top: .44em;
    left: 0;
    width: 24%;
    height: .12em;
    background: linear-gradient(90deg, transparent, #c7eaff, white, transparent);
    filter: drop-shadow(0 0 .12em #95ceff);
    animation: sweep 5s ease-in-out infinite;
  }
  .in-motion .motion {
    transform-box: fill-box;
    transform-origin: center;
  }
  .in-motion .glint { animation: twinkle 3.6s ease-in-out infinite; }
  .in-motion .snow { animation: snow 12s linear infinite; }
  .in-motion .snow-1 { animation-duration: 8.5s; }
  .in-motion .snow-2 { animation-duration: 6.5s; }
  .in-motion .burst { animation: burst 3.35s ease-out infinite; }
  .in-motion .peek { animation: peek 4.6s ease-in-out infinite; }
  .in-motion .wobble {
    transform-origin: center bottom;
    animation: wobble 4.2s ease-in-out infinite;
  }
  .in-motion .pulse { animation: pulse 3s ease-in-out infinite; }
  .in-motion .cloud { animation: drift 7s ease-in-out infinite alternate; }
  .in-motion .bloom {
    transform-origin: center bottom;
    animation: sway 2.8s ease-in-out infinite alternate;
  }
  .in-motion .rustle { animation: sway 2s ease-in-out infinite alternate; }
  .in-motion .fall { animation: fall 5s linear infinite; }
  .in-motion .flight { animation: flight 4s ease-in-out infinite; }
  .in-motion .flap { animation: flap .65s ease-in-out infinite; }
  .in-motion .motion, .in-motion[data-theme="standard"] .board::after {
    animation-play-state: var(--graphic-play-state, running);
  }
}

@keyframes sweep {
  0% { transform: translateX(-100%); opacity: 0; }
  14%, 38% { opacity: 1; }
  55%, 100% { transform: translateX(420%); opacity: 0; }
}
@keyframes twinkle {
  0%, 100% { transform: scale(.62); opacity: .5; }
  50% { transform: scale(1.1); opacity: 1; }
}
@keyframes snow {
  0% { transform: translate(0, 0); }
  25% { transform: translate(9px, 80px); }
  75% { transform: translate(-9px, 240px); }
  100% { transform: translate(0, 320px); }
}
@keyframes burst {
  0% { transform: scale(.12); opacity: 0; }
  12% { opacity: 1; }
  29% { transform: scale(.95); }
  52% { opacity: .95; }
  86%, 100% { transform: translateY(10px) scale(1.06); opacity: 0; }
}
@keyframes peek {
  0%, 15%, 100% { transform: translateY(12px); }
  32% { transform: translateY(-16px) rotate(5deg); }
  44%, 72% { transform: translateY(-9px); }
}
@keyframes wobble {
  0%, 16%, 100% { transform: rotate(0); }
  5% { transform: rotate(-7deg); }
  11% { transform: rotate(5deg); }
}
@keyframes pulse {
  0%, 29%, 100% { transform: scale(1); }
  9% { transform: scale(1.13); }
  15% { transform: scale(1.02); }
  21% { transform: scale(1.09); }
}
@keyframes drift {
  from { transform: translateX(22px); }
  to { transform: translateX(-29px); }
}
@keyframes sway {
  from { transform: rotate(-8deg); }
  to { transform: rotate(8deg); }
}
@keyframes fall {
  0% { transform: translate(0,-30px) rotate(-25deg); opacity: 0; }
  12%, 82% { opacity: 1; }
  25% { transform: translate(15px,65px) rotate(65deg); }
  50% { transform: translate(-12px,160px) rotate(-10deg); }
  75% { transform: translate(13px,255px) rotate(110deg); }
  100% { transform: translate(0,350px) rotate(175deg); opacity: 0; }
}
@keyframes flight {
  0%, 100% { transform: translate(-12px, 4px) rotate(-6deg); }
  40% { transform: translate(5px, -10px) rotate(3deg); }
  70% { transform: translate(13px, 4px) rotate(6deg); }
}
@keyframes flap {
  0%, 100% { transform: scaleY(1); }
  50% { transform: scaleY(.46); }
}
`;
