# Manual browser QA (390px and desktop)

None of these have been run yet. Check each at 390px and at desktop width.

- [ ] CSS loads and the console is free of errors on `/`, `/ask`, `/pool`, `/drop`, `/wallet`, `/crew`, `/shop`, `/admin`.
- [ ] `/drop`: the robot launcher does not cover the route map, its tap targets or the OTP ticket, including when scrolled to the bottom.
- [ ] Scroll walk: page scrolling animates the robot; scrolling inside a sheet or the assistant panel does not.
- [ ] Reduced motion (emulate in DevTools): robot holds still poses and the rider does not animate.
- [ ] Chips, badges and the over-budget alert wrap without clipping or sideways scroll.
- [ ] WebGL off (`chrome://flags` or `--disable-webgl`, then reload): the SVG mascot appears and the Santa toggle is handled cleanly.
- [ ] Santa outfit: toggle on and off; `aria-pressed` and the label match. It resets to on after reload.
- [ ] Assistant panel keeps the conversation across navigation.
- [ ] Add to cart, join pool and pool creation trigger the dance.
- [ ] Sign-in works on the deployed URLs, including a browser that blocks third-party cookies (a known risk).
