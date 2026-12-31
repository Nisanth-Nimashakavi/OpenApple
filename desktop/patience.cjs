'use strict';

// A timeout that does not count time the whole app stood still, as on a computer that just started.
// Once it runs again, timers go before answers that came in meanwhile, so wait for those first.
function patience(ms, expired) {
  let timer;
  // Only once, or it would never end where every timer runs late.
  const wait = (again) => {
    const due = Date.now() + ms;
    timer = setTimeout(() => (again && Date.now() - due > 100 ? wait(false) : expired()), ms);
  };
  wait(true);
  return () => clearTimeout(timer);
}
module.exports = { patience };
