// Things the main screen's shell runs once per session (and the testing window, where they apply):
//   - Focus schedules (data/focus.js) and Night Shift's schedule and warmth (shell/nightshift.js);
//   - in the session: trackpad gestures and Game Mode settings for the window manager (main/session/wm.js,
//     main/session/gamemode.js), Game Mode's notice and its Gaming Focus, and Shortcuts' keyboard shortcuts.
import { store } from '../core/store.js';
import { isSession, session as S } from '../core/layer.js';
import { startFocusSchedules, setFocus, activeFocus, focusModes } from '../data/focus.js';
import { startNightShift } from './nightshift.js';

export function startSessionExtras({ notify } = {}) {
  startFocusSchedules();
  startNightShift();
  import('../data/shortcuts.js').then((m) => m.startShortcuts()).catch((e) => console.error('[shortcuts]', e));
  // Lumen: started from a system snapshot, or recovered after an update
  import('./lumenbanner.js').then((m) => m.startLumenBanner({ notify })).catch((e) => console.error('[lumen]', e));
  if (!isSession || !S) return;

  // Settings › Mouse & Trackpad › More Gestures
  const gestures = () => S.send('wm:setGestures', { spaces: store.get('gestureSpaces') !== false, mission: store.get('gestureMission') !== false,
    launchpad: store.get('gestureLaunchpad') !== false, desktop: store.get('gestureDesktop') !== false, fingers: store.get('gestureFingers') === 4 ? 4 : 3 });
  // Settings › Game Mode
  const game = () => S.send('wm:setGameMode', { enabled: store.get('gameMode') !== false, vrr: store.get('gameModeVrr') !== false, tearing: !!store.get('gameModeTearing'),
    focus: store.get('gameModeFocus') !== false, performance: store.get('gameModePerformance') !== false });
  gestures(); game();
  store.on('change', (k) => { if (/^gesture/.test(k)) gestures(); if (/^gameMode/.test(k)) game(); });

  // Game Mode came on or went off: say so, and hold notifications with the Gaming Focus while it's on (unless you'd
  // already picked a Focus yourself — that one stays)
  S.on('session:gameMode', (m) => {
    const gaming = focusModes().find((f) => f.withGameMode) || focusModes().find((f) => f.id === 'gaming');
    if (m.on) {
      if (!m.manual) notify?.({ app: 'games', title: 'Game Mode On', body: `${m.title ? m.title + ' gets' : 'Games get'} the most from this computer: smoother frames, and notifications wait until you’re done.`, timeout: 4000 });
      if (m.focus && gaming && !activeFocus()) setFocus(gaming.id, { by: 'game' });
    } else if (store.get('focusBy') === 'game') setFocus(null);
  });
}
