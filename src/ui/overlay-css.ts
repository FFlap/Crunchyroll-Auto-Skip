export const OVERLAY_CSS = `
:host {
  all: initial;
  --ink: oklch(0.145 0.008 45);
  --hairline: oklch(0.34 0.013 45);
  --paper: oklch(0.965 0.020 85);
  --signal: oklch(0.645 0.212 39);
  --ease-out-expo: cubic-bezier(0.16, 1, 0.3, 1);
  --font-ui: 'CRAS Grotesk', ui-sans-serif, system-ui, sans-serif;
  --progress: 0;
}

.shell {
  position: fixed;
  z-index: 2147483647;
  display: flex;
  align-items: stretch;
  box-sizing: border-box;
  overflow: hidden;
  border: 1px solid var(--hairline);
  border-radius: 999px;
  background: var(--ink);
  font-family: var(--font-ui);
  isolation: isolate;
  opacity: 0;
  transform: translate3d(0, 5px, 0);
  transition: opacity 240ms var(--ease-out-expo), transform 240ms var(--ease-out-expo);
}

/* .shell sets display, which overrides [hidden]; keep a hidden overlay from blocking clicks. */
.shell[hidden] { display: none; }
.shell[data-enter='true'] { opacity: 1; transform: translate3d(0, 0, 0); }
.shell[data-leaving='true'] {
  pointer-events: none;
  opacity: 0;
  transform: translate3d(0, 3px, 0);
  transition-duration: 130ms;
}

.action {
  all: unset;
  position: relative;
  display: grid;
  flex: 1 1 auto;
  cursor: pointer;
  box-sizing: border-box;
}

.action:focus-visible { outline: 2px solid var(--paper); outline-offset: -4px; }

.fill {
  position: absolute;
  inset: 0;
  transform-origin: left center;
  transform: scaleX(var(--progress));
  background: var(--signal);
  will-change: transform;
}

.layer {
  grid-area: 1 / 1;
  position: relative;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 0 13px;
  box-sizing: border-box;
  pointer-events: none;
}

.layer[data-role='base'] { color: var(--paper); }
.layer[data-role='invert'] {
  color: var(--ink);
  clip-path: inset(0 calc(100% - var(--progress) * 100%) 0 0);
}

.label {
  font-size: 13px;
  font-weight: 600;
  letter-spacing: -0.014em;
  white-space: nowrap;
}

.readout {
  font-size: 12px;
  font-weight: 400;
  font-variant-numeric: proportional-nums;
  font-feature-settings: 'pnum' 1;
  letter-spacing: -0.006em;
  white-space: nowrap;
  flex: 0 0 auto;
  min-width: 2.6rem;
  text-align: right;
  opacity: 0.85;
}


.shell[data-phase='firing'] .fill { transform: scaleX(1); transition: transform 140ms var(--ease-out-expo); }
.shell[data-phase='firing'] .layer[data-role='invert'] {
  clip-path: inset(0 0 0 0);
  transition: clip-path 140ms var(--ease-out-expo);
}
@media (prefers-reduced-motion: reduce) {
  .shell { transform: none !important; transition: opacity 120ms linear; }
  .shell[data-phase='firing'] .fill,
  .shell[data-phase='firing'] .layer[data-role='invert'] { transition: none; }
}
`;
