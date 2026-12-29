// Input: keyboards (global shortcuts, Alt+Tab, Sticky / Slow / Bounce Keys), the pointer (focus follows it, click
// to focus, resize handles around windows, Alt-drag, the screen edges that reveal a hidden Dock), the clipboard
// (Clipboard History hears of every copy), typing text for the Emoji & Symbols picker, and mouse / trackpad
// settings (libinput: Settings › Mouse & Trackpad).
#include "liquid.h"
#include <errno.h>
#include <fcntl.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <unistd.h>
#include <linux/input-event-codes.h>
#include <libinput.h>
#include <wlr/backend/libinput.h>
#include <wlr/backend/session.h>
#include <wlr/interfaces/wlr_keyboard.h>
#include <wlr/types/wlr_cursor_shape_v1.h>
#include <wlr/types/wlr_data_device.h>
#include <wlr/types/wlr_pointer.h>
#include <wlr/types/wlr_primary_selection.h>
#include <wlr/types/wlr_virtual_keyboard_v1.h>

#define HANDLE 8         // how far outside a window its edges can be grabbed to resize it
#define MODS (WLR_MODIFIER_SHIFT | WLR_MODIFIER_CTRL | WLR_MODIFIER_ALT | WLR_MODIFIER_LOGO)

static struct wlr_surface *pressed_surface;   // while a button is held: the surface that got the press
static double press_ox, press_oy, press_k = 1;  // where that surface's origin is on screen, and its zoom
// the window that surface belongs to, and where it was at the press: a window dragged by its own title bar (built-in
// apps, GTK header bars) moves under the held pointer, and the surface's origin moves with it. Without this, the app
// would see the pointer drift by however far the window has moved (hover highlights a "ghost" pointer away).
static uint32_t press_view;
static int press_vx, press_vy;
static uint32_t swallowed;                    // buttons whose press went to the window manager instead
static const char *cursor_image = NULL;
static struct wl_list pointers;               // struct pdev.link: pointing devices, for their settings

struct pdev { struct wl_list link; struct wlr_input_device *dev; struct wl_listener destroy; };

static void set_cursor_image(struct server *s, const char *name) {
	if (cursor_image == name || !s->xcursor) return;
	cursor_image = name;
	wlr_cursor_set_xcursor(s->cursor, s->xcursor, name);
}

/* ------------------------------------------------------------------ keyboard focus */
void keyboard_focus_surface(struct server *s, struct wlr_surface *surface) {
	s->focused_surface = surface;
	if (!surface) { wlr_seat_keyboard_notify_clear_focus(s->seat); return; }
	struct wlr_keyboard *kb = wlr_seat_get_keyboard(s->seat);
	if (kb) wlr_seat_keyboard_notify_enter(s->seat, surface, kb->keycodes, kb->num_keycodes, &kb->modifiers);
	else wlr_seat_keyboard_notify_enter(s->seat, surface, NULL, 0, NULL);
	// a game that captures the pointer gets it back when it's focused again
	struct wlr_pointer_constraint_v1 *c = wlr_pointer_constraints_v1_constraint_for_surface(s->constraints, surface, s->seat);
	if (s->active_constraint && s->active_constraint != c) { wlr_pointer_constraint_v1_send_deactivated(s->active_constraint); s->active_constraint = NULL; }
	if (c && s->active_constraint != c) { s->active_constraint = c; wlr_pointer_constraint_v1_send_activated(c); }
}

/* ------------------------------------------------------------------ keyboard */
static void notify_idle(struct server *s) {
	s->last_input_ms = now_ms();
	// asleep: a key press or pointer movement wakes the monitors at once (the window manager hears it next tick)
	if (s->screens_off) outputs_set_power(s, true);
	wlr_idle_notifier_v1_notify_activity(s->idle_notifier, s->seat);
}

static xkb_keysym_t base_sym(struct wlr_keyboard *kb, uint32_t keycode) {
	const xkb_keysym_t *syms;
	int n = xkb_keymap_key_get_syms_by_level(kb->keymap, keycode + 8, 0, 0, &syms);
	return n > 0 ? syms[0] : XKB_KEY_NoSymbol;
}
static bool is_modifier(xkb_keysym_t s) { return (s >= XKB_KEY_Shift_L && s <= XKB_KEY_Hyper_R) || s == XKB_KEY_ISO_Level3_Shift; }
static uint32_t modifier_bit(xkb_keysym_t s) {
	switch (s) {
	case XKB_KEY_Shift_L: case XKB_KEY_Shift_R: return WLR_MODIFIER_SHIFT;
	case XKB_KEY_Control_L: case XKB_KEY_Control_R: return WLR_MODIFIER_CTRL;
	case XKB_KEY_Alt_L: case XKB_KEY_Alt_R: case XKB_KEY_Meta_L: case XKB_KEY_Meta_R: return WLR_MODIFIER_ALT;
	case XKB_KEY_Super_L: case XKB_KEY_Super_R: return WLR_MODIFIER_LOGO;
	default: return 0;
	}
}

static uint32_t eaten[32]; static int neaten;   // pressed keys whose press was a shortcut: their release is eaten too
static bool eat_release(uint32_t code) {
	for (int i = 0; i < neaten; i++) if (eaten[i] == code) { eaten[i] = eaten[--neaten]; return true; }
	return false;
}

// Sticky Keys: modifiers latched by a tap are added to the next key (and locked by a second tap)
static uint32_t sticky_locked, sticky_pending;
static void send_mods(struct server *s, struct wlr_keyboard *kb) {
	struct wlr_keyboard_modifiers m = kb->modifiers;
	uint32_t extra = s->sticky ? (s->sticky_latched | sticky_locked) : 0;
	if (extra) {
		// wlroots' modifier bits are xkb's real-modifier order: Shift, Lock, Control, Mod1 (Alt), Mod2, Mod3, Mod4 (Super), Mod5
		m.depressed |= extra;
	}
	wlr_seat_keyboard_notify_modifiers(s->seat, &m);
}

static void deliver_key(struct server *s, struct wlr_keyboard *kb, uint32_t time, uint32_t code, uint32_t state) {
	wlr_seat_set_keyboard(s->seat, kb);
	wlr_seat_keyboard_notify_key(s->seat, time, code, state);
}

// Slow Keys: a key counts only once it has been held for a moment
static struct { struct server *s; struct wlr_keyboard *kb; uint32_t code, time; bool armed; } slow;
static struct wl_event_source *slow_timer;
static int slow_fire(void *data) {
	if (slow.armed) { slow.armed = false; deliver_key(slow.s, slow.kb, slow.time, slow.code, WL_KEYBOARD_KEY_STATE_PRESSED); }
	return 0;
}

static bool handle_shortcut(struct server *s, struct wlr_keyboard *kb, uint32_t code, bool down, uint32_t mods) {
	xkb_keysym_t sym = base_sym(kb, code);
	if (s->kb_grab) {
		// Alt+Tab is held: every key is the window manager's (releasing Alt or Super picks the app)
		char name[64] = "";
		xkb_keysym_get_name(sym, name, sizeof name);
		ipc_send(s, "{\"ev\":\"rawkey\",\"sym\":%u,\"name\":\"%s\",\"down\":%s,\"mods\":%u}", sym, name, down ? "true" : "false", mods);
		if (!down && (sym == XKB_KEY_Alt_L || sym == XKB_KEY_Alt_R || sym == XKB_KEY_Super_L || sym == XKB_KEY_Super_R)) s->kb_grab = false;
		if (down) { if (neaten < 32) eaten[neaten++] = code; }
		else eat_release(code);
		return true;
	}
	if (!down) return eat_release(code);
	// Ctrl+Alt+F1…F12: another virtual terminal (the login screen, a text console)
	if (sym >= XKB_KEY_XF86Switch_VT_1 && sym <= XKB_KEY_XF86Switch_VT_12 && s->session) {
		wlr_session_change_vt(s->session, sym - XKB_KEY_XF86Switch_VT_1 + 1);
		return true;
	}
	if (!wm_connected(s)) return false;
	uint32_t m = mods & MODS;
	for (int i = 0; i < s->nbinds; i++) {
		struct binding *b = &s->binds[i];
		if (b->sym != sym || b->mods != m) continue;
		if (s->locked && strcmp(b->name, "lock")) continue;
		ipc_send(s, "{\"ev\":\"key\",\"name\":\"%s\"}", b->name);
		if (!strncmp(b->name, "switcher", 8)) s->kb_grab = true;
		if (neaten < 32) eaten[neaten++] = code;
		return true;
	}
	return false;
}

static void keyboard_key(struct wl_listener *l, void *data) {
	struct keyboard *k = wl_container_of(l, k, key);
	struct server *s = k->server;
	struct wlr_keyboard_key_event *ev = data;
	bool down = ev->state == WL_KEYBOARD_KEY_STATE_PRESSED;
	notify_idle(s);
	uint32_t mods = wlr_keyboard_get_modifiers(k->wlr) | (s->sticky ? (s->sticky_latched | sticky_locked) : 0);
	xkb_keysym_t sym = base_sym(k->wlr, ev->keycode);
	// Bounce Keys: the same key again right after it was let go is ignored
	if (s->bounce && down && ev->keycode == s->last_key && now_ms() - s->last_key_ms < s->bounce_ms) return;
	if (!down) { s->last_key = ev->keycode; s->last_key_ms = now_ms(); }
	if (handle_shortcut(s, k->wlr, ev->keycode, down, mods)) return;
	// Sticky Keys
	if (s->sticky) {
		uint32_t bit = modifier_bit(sym);
		if (bit) {
			if (down) sticky_pending = bit;
			else if (sticky_pending == bit) {
				// tapped on its own: latch it, tapped again: lock it, a third time: off
				if (sticky_locked & bit) sticky_locked &= ~bit;
				else if (s->sticky_latched & bit) { s->sticky_latched &= ~bit; sticky_locked |= bit; }
				else s->sticky_latched |= bit;
				sticky_pending = 0;
				send_mods(s, k->wlr);
			}
		} else if (down) sticky_pending = 0;
	}
	// Slow Keys (not for modifiers: they'd never combine)
	if (s->slow && !is_modifier(sym)) {
		if (down) {
			if (!slow_timer) slow_timer = wl_event_loop_add_timer(s->loop, slow_fire, NULL);
			slow.s = s; slow.kb = k->wlr; slow.code = ev->keycode; slow.time = ev->time_msec; slow.armed = true;
			wl_event_source_timer_update(slow_timer, s->slow_ms);
			return;
		}
		if (slow.armed && slow.code == ev->keycode) { slow.armed = false; return; }   // let go too soon: never typed
	}
	deliver_key(s, k->wlr, ev->time_msec, ev->keycode, ev->state);
	// a latched modifier lasts for one key
	if (s->sticky && !down && !is_modifier(sym) && s->sticky_latched) { s->sticky_latched = 0; send_mods(s, k->wlr); }
}

static void keyboard_modifiers(struct wl_listener *l, void *data) {
	struct keyboard *k = wl_container_of(l, k, modifiers);
	wlr_seat_set_keyboard(k->server->seat, k->wlr);
	send_mods(k->server, k->wlr);
}

static void keyboard_destroy(struct wl_listener *l, void *data) {
	struct keyboard *k = wl_container_of(l, k, destroy);
	wl_list_remove(&k->key.link); wl_list_remove(&k->modifiers.link); wl_list_remove(&k->destroy.link);
	wl_list_remove(&k->link);
	free(k);
}

/* ------------------------------------------------------------------ keyboard layout */
// The layout every keyboard uses. At first XKB_DEFAULT_LAYOUT / _VARIANT / _OPTIONS: session/liquid-desktop-session
// sets them from Settings › Keyboard, or else from the system's layout (localectl's 00-keyboard.conf), keeping what
// the environment already had. "keymap" (ipc.c: Settings, liquid-desktop-keymap) changes it while the session
// runs; keyboards plugged in later get the new one too.
static struct xkb_keymap *layout_keymap;

static struct xkb_keymap *current_keymap(void) {
	if (layout_keymap) return layout_keymap;
	struct xkb_context *ctx = xkb_context_new(XKB_CONTEXT_NO_FLAGS);
	if (!ctx) return NULL;
	layout_keymap = xkb_keymap_new_from_names(ctx, NULL, XKB_KEYMAP_COMPILE_NO_FLAGS);
	if (!layout_keymap) {
		wlr_log(WLR_ERROR, "the keyboard layout from XKB_DEFAULT_LAYOUT (%s) doesn't compile: using us", getenv("XKB_DEFAULT_LAYOUT") ?: "unset");
		struct xkb_rule_names us = { .layout = "us", .options = "" };
		layout_keymap = xkb_keymap_new_from_names(ctx, &us, XKB_KEYMAP_COMPILE_NO_FLAGS);
	}
	xkb_context_unref(ctx);
	return layout_keymap;
}

/**
 * Another layout for every keyboard (but virtual ones, which bring their own). Empty variant / options: none.
 * False if xkbcommon can't make a keymap of it (an unknown layout or variant); nothing changes then.
 */
bool input_set_keymap(struct server *s, const char *layout, const char *variant, const char *options) {
	// (only what's given: the environment's defaults would otherwise fill the empty fields, e.g. an old variant
	// that the new layout doesn't have)
	struct xkb_context *ctx = xkb_context_new(XKB_CONTEXT_NO_ENVIRONMENT_NAMES);
	if (!ctx) return false;
	struct xkb_rule_names names = { .layout = layout, .variant = variant ? variant : "", .options = options ? options : "" };
	struct xkb_keymap *km = layout && *layout ? xkb_keymap_new_from_names(ctx, &names, XKB_KEYMAP_COMPILE_NO_FLAGS) : NULL;
	xkb_context_unref(ctx);
	if (!km) return false;
	if (layout_keymap) xkb_keymap_unref(layout_keymap);
	layout_keymap = km;
	struct keyboard *k;
	int n = 0;
	wl_list_for_each(k, &s->keyboards, link) if (!k->own_keymap) { wlr_keyboard_set_keymap(k->wlr, km); n++; }
	wlr_log(WLR_INFO, "keyboard layout: %s%s%s%s%s (%d keyboard%s)", layout, *names.variant ? " variant " : "", names.variant,
		*names.options ? " options " : "", names.options, n, n == 1 ? "" : "s");
	return true;
}

static void add_keyboard(struct server *s, struct wlr_keyboard *kb, bool own_keymap) {
	struct keyboard *k = calloc(1, sizeof *k);
	k->server = s; k->wlr = kb; k->own_keymap = own_keymap;
	if (!own_keymap) {
		struct xkb_keymap *km = current_keymap();
		if (km) wlr_keyboard_set_keymap(kb, km);
		wlr_keyboard_set_repeat_info(kb, 30, 450);
	}
	k->key.notify = keyboard_key; wl_signal_add(&kb->events.key, &k->key);
	k->modifiers.notify = keyboard_modifiers; wl_signal_add(&kb->events.modifiers, &k->modifiers);
	k->destroy.notify = keyboard_destroy; wl_signal_add(&kb->base.events.destroy, &k->destroy);
	wlr_seat_set_keyboard(s->seat, kb);
	wl_list_insert(&s->keyboards, &k->link);
}

/* ------------------------------------------------------------------ pointer */
static void apply_pointer_config(struct server *s, struct wlr_input_device *dev);

static void pdev_destroy(struct wl_listener *l, void *data) {
	struct pdev *p = wl_container_of(l, p, destroy);
	wl_list_remove(&p->destroy.link); wl_list_remove(&p->link);
	free(p);
}

static void new_input(struct wl_listener *l, void *data) {
	struct server *s = wl_container_of(l, s, new_input);
	struct wlr_input_device *dev = data;
	switch (dev->type) {
	case WLR_INPUT_DEVICE_KEYBOARD: {
		// (a virtual keyboard — wtype, an on-screen keyboard — brings its own keymap)
		bool virt = wlr_input_device_get_virtual_keyboard(dev) != NULL;
		add_keyboard(s, wlr_keyboard_from_input_device(dev), virt);
		break;
	}
	case WLR_INPUT_DEVICE_POINTER: case WLR_INPUT_DEVICE_TOUCH: case WLR_INPUT_DEVICE_TABLET: {
		wlr_cursor_attach_input_device(s->cursor, dev);
		struct pdev *p = calloc(1, sizeof *p);
		p->dev = dev;
		p->destroy.notify = pdev_destroy; wl_signal_add(&dev->events.destroy, &p->destroy);
		wl_list_insert(&pointers, &p->link);
		apply_pointer_config(s, dev);
		break;
	}
	default: break;
	}
	uint32_t caps = WL_SEAT_CAPABILITY_POINTER;
	if (!wl_list_empty(&s->keyboards)) caps |= WL_SEAT_CAPABILITY_KEYBOARD;
	wlr_seat_set_capabilities(s->seat, caps);
}

// the window whose edge (just outside it) is under the pointer, above `stop` in the stacking order
static struct view *edge_at(struct server *s, double lx, double ly, struct view *stop, const char **dir) {
	if (s->locked) return NULL;   // (the windows are hidden behind the lock)
	struct wlr_scene_node *n;
	wl_list_for_each_reverse(n, &s->l_windows->children, link) {
		struct view *v = n->data;
		if (!v) continue;
		if (v == stop) return NULL;
		if (!n->enabled || v->role != ROLE_WINDOW || !v->mapped || v->w <= 0) continue;
		double x = lx - v->x, y = ly - v->y;
		if (x < -HANDLE || y < -HANDLE || x >= v->w + HANDLE || y >= v->h + HANDLE) continue;
		if (x >= 0 && y >= 0 && x < v->w && y < v->h) return NULL;   // inside a window: not an edge
		bool n_ = y < 0, s_ = y >= v->h, w_ = x < 0, e_ = x >= v->w;
		// near a corner, it's the corner
		if (!n_ && !s_) { n_ = y < 16 && (w_ || e_); s_ = y >= v->h - 16 && (w_ || e_); }
		if (!w_ && !e_) { w_ = x < 16 && (n_ || s_); e_ = x >= v->w - 16 && (n_ || s_); }
		static const char *names[3][3] = { { "nw", "n", "ne" }, { "w", "", "e" }, { "sw", "s", "se" } };
		*dir = names[n_ ? 0 : s_ ? 2 : 1][w_ ? 0 : e_ ? 2 : 1];
		return v;
	}
	return NULL;
}
static const char *edge_cursor(const char *dir) {
	if (!strcmp(dir, "n") || !strcmp(dir, "s")) return "ns-resize";
	if (!strcmp(dir, "e") || !strcmp(dir, "w")) return "ew-resize";
	if (!strcmp(dir, "nw") || !strcmp(dir, "se")) return "nwse-resize";
	return "nesw-resize";
}

static int edge_fire(void *data) {
	struct server *s = data;
	// not while a game holds the pointer, or a button is down (dragging something to the edge)
	if (s->edge_side && !s->active_constraint && !s->buttons && wm_connected(s))
		ipc_send(s, "{\"ev\":\"edge\",\"side\":\"%s\"}", s->edge_side == 1 ? "top" : "bottom");
	return 0;
}
static void check_edges(struct server *s) {
	int side = 0;
	struct output *o = primary_output(s);
	if (o && (s->edge_top || s->edge_bottom)) {
		struct wlr_box b; wlr_output_layout_get_box(s->layout, o->wlr, &b);
		double x = s->cursor->x, y = s->cursor->y;
		if (x >= b.x && x < b.x + b.width) {
			if (s->edge_bottom && y >= b.y + b.height - 2) side = 2;
			else if (s->edge_top && y <= b.y + 0.5) side = 1;
		}
	}
	if (side == s->edge_side) return;
	s->edge_side = side;
	if (!s->edge_timer) s->edge_timer = wl_event_loop_add_timer(s->loop, edge_fire, s);
	wl_event_source_timer_update(s->edge_timer, side ? (side == 2 ? 280 : 220) : 0);
}

static void process_motion(struct server *s, uint32_t time) {
	double lx = s->cursor->x, ly = s->cursor->y;
	if (s->track && wm_connected(s)) {
		struct wlr_keyboard *kb = wlr_seat_get_keyboard(s->seat);
		ipc_send(s, "{\"ev\":\"motion\",\"x\":%.1f,\"y\":%.1f,\"buttons\":%u,\"mods\":%u}", lx, ly, s->buttons, kb ? wlr_keyboard_get_modifiers(kb) : 0);
	}
	check_edges(s);
	// a button is held on a surface: it keeps getting the pointer (drags inside apps, scroll bars, selections)
	if (pressed_surface && s->buttons && !s->seat->drag) {
		struct view *pv = press_view ? view_by_id(s, press_view) : NULL;
		double ox = press_ox + (pv ? pv->x - press_vx : 0), oy = press_oy + (pv ? pv->y - press_vy : 0);
		wlr_seat_pointer_notify_motion(s->seat, time, (lx - ox) / press_k, (ly - oy) / press_k);
		return;
	}
	double sx, sy;
	struct wlr_surface *surface = NULL;
	struct view *v = view_at(s, lx, ly, &surface, &sx, &sy);
	s->pointer_view = v;
	const char *dir = NULL;
	struct view *ev = (!v || v->role == ROLE_WINDOW || v->role == ROLE_DESKTOP || v->role == ROLE_NEW) ? edge_at(s, lx, ly, v && v->role != ROLE_DESKTOP ? v : NULL, &dir) : NULL;
	if (ev && dir && *dir) {
		wlr_seat_pointer_notify_clear_focus(s->seat);
		set_cursor_image(s, edge_cursor(dir));
		return;
	}
	if (!surface) {
		wlr_seat_pointer_notify_clear_focus(s->seat);
		set_cursor_image(s, "default");
		return;
	}
	if (s->seat->pointer_state.focused_surface != surface) cursor_image = NULL;   // the app sets its own
	wlr_seat_pointer_notify_enter(s->seat, surface, sx, sy);
	wlr_seat_pointer_notify_motion(s->seat, time, sx, sy);
}

void pointer_refocus(struct server *s) { if (!s->buttons) process_motion(s, (uint32_t)now_ms()); }

static void cursor_motion(struct wl_listener *l, void *data) {
	struct server *s = wl_container_of(l, s, cursor_motion);
	struct wlr_pointer_motion_event *ev = data;
	notify_idle(s);
	wlr_relative_pointer_manager_v1_send_relative_motion(s->relative, s->seat, (uint64_t)ev->time_msec * 1000, ev->delta_x, ev->delta_y, ev->unaccel_dx, ev->unaccel_dy);
	struct wlr_pointer_constraint_v1 *c = s->active_constraint;
	if (c && c->surface == s->seat->pointer_state.focused_surface) {
		if (c->type == WLR_POINTER_CONSTRAINT_V1_LOCKED) return;   // a game looking around: the pointer stays put
		// confined: kept inside the window
		struct view *v = s->focused;
		if (v) {
			double nx = s->cursor->x + ev->delta_x, ny = s->cursor->y + ev->delta_y;
			double x0 = v->x, y0 = v->y + v->tb, x1 = v->x + v->w - 1, y1 = v->y + v->h - 1;
			nx = nx < x0 ? x0 : nx > x1 ? x1 : nx; ny = ny < y0 ? y0 : ny > y1 ? y1 : ny;
			wlr_cursor_warp_closest(s->cursor, &ev->pointer->base, nx, ny);
			process_motion(s, ev->time_msec);
			return;
		}
	}
	wlr_cursor_move(s->cursor, &ev->pointer->base, ev->delta_x, ev->delta_y);
	process_motion(s, ev->time_msec);
}
static void cursor_motion_absolute(struct wl_listener *l, void *data) {
	struct server *s = wl_container_of(l, s, cursor_motion_absolute);
	struct wlr_pointer_motion_absolute_event *ev = data;
	notify_idle(s);
	double ox = s->cursor->x, oy = s->cursor->y;
	wlr_cursor_warp_absolute(s->cursor, &ev->pointer->base, ev->x, ev->y);
	wlr_relative_pointer_manager_v1_send_relative_motion(s->relative, s->seat, (uint64_t)ev->time_msec * 1000, s->cursor->x - ox, s->cursor->y - oy, s->cursor->x - ox, s->cursor->y - oy);
	process_motion(s, ev->time_msec);
}

static void cursor_button(struct wl_listener *l, void *data);

/** For tools/wl-test.sh (testclick): the pointer moves to X Y and the left button goes down (1) or up (0) there, as
 * if a mouse did it; 2 only moves it (dragging, with the button held). */
void test_pointer(struct server *s, double x, double y, int state) {
	wlr_cursor_warp(s->cursor, NULL, x, y);
	uint32_t t = (uint32_t)now_ms();
	process_motion(s, t);
	input_drag_follow(s);
	if (state == 2) { wlr_seat_pointer_notify_frame(s->seat); return; }
	bool down = state == 1;
	struct wlr_pointer_button_event ev = { .time_msec = t, .button = BTN_LEFT,
		.state = down ? WL_POINTER_BUTTON_STATE_PRESSED : WL_POINTER_BUTTON_STATE_RELEASED };
	cursor_button(&s->cursor_button, &ev);
	wlr_seat_pointer_notify_frame(s->seat);
}

static void cursor_button(struct wl_listener *l, void *data) {
	struct server *s = wl_container_of(l, s, cursor_button);
	struct wlr_pointer_button_event *ev = data;
	notify_idle(s);
	uint32_t bit = ev->button >= BTN_LEFT && ev->button < BTN_LEFT + 16 ? 1u << (ev->button - BTN_LEFT) : 0;
	bool down = ev->state == WL_POINTER_BUTTON_STATE_PRESSED;
	if (!down) {
		s->buttons &= ~bit;
		if (swallowed & bit) { swallowed &= ~bit; if (!s->buttons) pressed_surface = NULL; return; }
		wlr_seat_pointer_notify_button(s->seat, ev->time_msec, ev->button, ev->state);
		if (!s->buttons) { pressed_surface = NULL; process_motion(s, ev->time_msec); }
		return;
	}
	s->buttons |= bit;
	double lx = s->cursor->x, ly = s->cursor->y, sx = 0, sy = 0;
	struct wlr_surface *surface = NULL;
	struct view *v = view_at(s, lx, ly, &surface, &sx, &sy);
	struct view *owner = v && v->role == ROLE_FRAME ? v->frame_of : v;
	// just outside a window's edge: resize it
	const char *dir = NULL;
	struct view *ev2 = (!v || v->role == ROLE_WINDOW || v->role == ROLE_DESKTOP || v->role == ROLE_NEW) ? edge_at(s, lx, ly, v && v->role != ROLE_DESKTOP ? v : NULL, &dir) : NULL;
	if (ev2 && dir && *dir && ev->button == BTN_LEFT && wm_connected(s)) {
		swallowed |= bit;
		ipc_send(s, "{\"ev\":\"resize-press\",\"id\":%u,\"dir\":\"%s\"}", ev2->id, dir);
		return;
	}
	// Alt / Super + left drag moves a window from anywhere in it, + right drag resizes it (like KWin)
	struct wlr_keyboard *kb = wlr_seat_get_keyboard(s->seat);
	uint32_t mods = kb ? wlr_keyboard_get_modifiers(kb) : 0;
	if (owner && owner->role == ROLE_WINDOW && (mods & (WLR_MODIFIER_ALT | WLR_MODIFIER_LOGO)) && (ev->button == BTN_LEFT || ev->button == BTN_RIGHT) && wm_connected(s) && !s->active_constraint) {
		swallowed |= bit;
		ipc_send(s, "{\"ev\":\"modclick\",\"id\":%u,\"button\":%d}", owner->id, ev->button == BTN_LEFT ? 1 : 3);
		return;
	}
	// a click on a window that isn't the active one: the window manager brings it forward (the click goes on to the app)
	if (owner && (owner->role == ROLE_WINDOW || owner->role == ROLE_NEW) && s->focused != owner) {
		if (wm_connected(s)) ipc_send(s, "{\"ev\":\"click\",\"id\":%u}", owner->id);
		else view_focus(s, owner);
	}
	if (!v && surface) {
		// a layer-shell panel or an X11 menu that takes the keyboard on click
		struct wlr_layer_surface_v1 *ls = wlr_layer_surface_v1_try_from_wlr_surface(surface);
		if (ls && ls->current.keyboard_interactive) keyboard_focus_surface(s, surface);
	}
	if (surface) {
		pressed_surface = surface;
		press_k = 1;
		if (v && v->android && !(v->frame && ly - v->y < v->tb)) {
			extern double android_zoom_of(struct view *v);
			press_k = android_zoom_of(v);
		}
		press_ox = lx - sx * press_k; press_oy = ly - sy * press_k;
		press_view = v ? v->id : 0;
		if (v) { press_vx = v->x; press_vy = v->y; }
		wlr_seat_pointer_notify_enter(s->seat, surface, sx, sy);
	}
	wlr_seat_pointer_notify_button(s->seat, ev->time_msec, ev->button, ev->state);
}

static void cursor_axis(struct wl_listener *l, void *data) {
	struct server *s = wl_container_of(l, s, cursor_axis);
	struct wlr_pointer_axis_event *ev = data;
	notify_idle(s);
	wlr_seat_pointer_notify_axis(s->seat, ev->time_msec, ev->orientation, ev->delta, ev->delta_discrete, ev->source, ev->relative_direction);
}
static void cursor_frame(struct wl_listener *l, void *data) {
	struct server *s = wl_container_of(l, s, cursor_frame);
	wlr_seat_pointer_notify_frame(s->seat);
}

static void request_cursor(struct wl_listener *l, void *data) {
	struct server *s = wl_container_of(l, s, request_cursor);
	struct wlr_seat_pointer_request_set_cursor_event *ev = data;
	if (s->seat->pointer_state.focused_client != ev->seat_client) return;
	cursor_image = NULL;
	wlr_cursor_set_surface(s->cursor, ev->surface, ev->hotspot_x, ev->hotspot_y);
}
static void request_cursor_shape(struct wl_listener *l, void *data) {
	struct server *s = wl_container_of(l, s, request_cursor_shape);
	struct wlr_cursor_shape_manager_v1_request_set_shape_event *ev = data;
	if (s->seat->pointer_state.focused_client != ev->seat_client || !s->xcursor) return;
	cursor_image = NULL;
	wlr_cursor_set_xcursor(s->cursor, s->xcursor, wlr_cursor_shape_v1_name(ev->shape));
}

/* ------------------------------------------------------------------ drag and drop */
static struct wl_listener drag_icon_destroy;
static struct wlr_scene_tree *drag_icon;
static void on_drag_icon_destroy(struct wl_listener *l, void *data) { wl_list_remove(&drag_icon_destroy.link); drag_icon = NULL; }
static void request_start_drag(struct wl_listener *l, void *data) {
	struct server *s = wl_container_of(l, s, request_start_drag);
	struct wlr_seat_request_start_drag_event *ev = data;
	if (wlr_seat_validate_pointer_grab_serial(s->seat, ev->origin, ev->serial)) wlr_seat_start_pointer_drag(s->seat, ev->drag, ev->serial);
	else wlr_data_source_destroy(ev->drag->source);
}
static void start_drag(struct wl_listener *l, void *data) {
	struct server *s = wl_container_of(l, s, start_drag);
	struct wlr_drag *drag = data;
	pressed_surface = NULL;
	if (!drag->icon) return;
	drag_icon = wlr_scene_drag_icon_create(s->l_drag, drag->icon);
	drag_icon_destroy.notify = on_drag_icon_destroy;
	wl_signal_add(&drag->icon->events.destroy, &drag_icon_destroy);
}
static void move_drag_icon(struct server *s) { if (drag_icon) wlr_scene_node_set_position(&drag_icon->node, s->cursor->x, s->cursor->y); }

/* ------------------------------------------------------------------ the clipboard */
// Every copy is read here (text, HTML and pictures) and handed to the window manager for Clipboard History:
// LiquidDesktop's own windows can't read the clipboard while they don't have the keyboard.
struct clip_read { struct server *s; int fd; struct wl_event_source *src; char *buf; size_t len, cap; char mime[64]; char path[320]; FILE *file; };
static char clip_dir[256];
static int clip_seq;

static int clip_readable(int fd, uint32_t mask, void *data) {
	struct clip_read *c = data;
	char tmp[65536];
	ssize_t n = read(fd, tmp, sizeof tmp);
	if (n > 0) {
		if (c->file) { if (c->len + n < 40u * 1024 * 1024) fwrite(tmp, 1, n, c->file); c->len += n; }
		else if (c->len + n < 2u * 1024 * 1024) {
			if (c->len + n + 1 > c->cap) { c->cap = (c->len + n + 1) * 2; c->buf = realloc(c->buf, c->cap); }
			memcpy(c->buf + c->len, tmp, n); c->len += n; c->buf[c->len] = 0;
		}
		return 0;
	}
	if (n < 0 && (errno == EAGAIN || errno == EINTR)) return 0;
	// done: tell the window manager
	if (c->file) {
		fclose(c->file);
		if (c->len) { char p[400]; json_str(p, sizeof p, c->path); ipc_send(c->s, "{\"ev\":\"selection\",\"mime\":\"%s\",\"file\":%s}", c->mime, p); }
	} else if (c->buf && c->len) {
		size_t cap = c->len * 6 + 3;
		char *j = malloc(cap);
		if (j) { json_str(j, cap, c->buf); ipc_send(c->s, "{\"ev\":\"selection\",\"mime\":\"%s\",\"text\":%s}", c->mime, j); free(j); }
	}
	wl_event_source_remove(c->src);
	close(fd);
	free(c->buf);
	free(c);
	return 0;
}

static bool offers(struct wlr_data_source *src, const char *mime) {
	char **m;
	wl_array_for_each(m, &src->mime_types) if (!strcmp(*m, mime)) return true;
	return false;
}
static void clip_read(struct server *s, struct wlr_data_source *src, const char *mime, bool to_file) {
	int p[2];
	if (pipe2(p, O_CLOEXEC | O_NONBLOCK) < 0) return;
	struct clip_read *c = calloc(1, sizeof *c);
	c->s = s; c->fd = p[0];
	snprintf(c->mime, sizeof c->mime, "%s", mime);
	if (to_file) {
		snprintf(c->path, sizeof c->path, "%s/clip-%d.%s", clip_dir, ++clip_seq % 4, strstr(mime, "png") ? "png" : "bin");
		c->file = fopen(c->path, "wb");
		if (!c->file) { close(p[0]); close(p[1]); free(c); return; }
	}
	wlr_data_source_send(src, mime, p[1]);
	close(p[1]);
	c->src = wl_event_loop_add_fd(s->loop, p[0], WL_EVENT_READABLE, clip_readable, c);
}

static void set_selection(struct wl_listener *l, void *data) {
	struct server *s = wl_container_of(l, s, request_set_selection);
	struct wlr_seat_request_set_selection_event *ev = data;
	wlr_seat_set_selection(s->seat, ev->source, ev->serial);
}
static struct wl_listener selection_changed;
static void on_selection_changed(struct wl_listener *l, void *data) {
	struct wlr_seat *seat = data;
	struct server *s = seat->data;
	struct wlr_data_source *src = seat->selection_source;
	if (!src || !wm_connected(s)) return;
	// password managers ask clipboard managers to look away
	if (offers(src, "x-kde-passwordManagerHint")) { ipc_send(s, "{\"ev\":\"selection\",\"secret\":true}"); return; }
	const char *text = offers(src, "text/plain;charset=utf-8") ? "text/plain;charset=utf-8" : offers(src, "text/plain") ? "text/plain" : offers(src, "UTF8_STRING") ? "UTF8_STRING" : NULL;
	if (text) {
		clip_read(s, src, text, false);
		if (offers(src, "text/html")) clip_read(s, src, "text/html", false);
		return;
	}
	if (offers(src, "image/png")) clip_read(s, src, "image/png", true);
}
static void set_primary(struct wl_listener *l, void *data) {
	struct server *s = wl_container_of(l, s, request_set_primary_selection);
	struct wlr_seat_request_set_primary_selection_event *ev = data;
	wlr_seat_set_primary_selection(s->seat, ev->source, ev->serial);
}

/* ------------------------------------------------------------------ pointer constraints (games) */
struct constraint { struct wlr_pointer_constraint_v1 *c; struct wl_listener destroy; struct server *s; };
static void constraint_destroy(struct wl_listener *l, void *data) {
	struct constraint *c = wl_container_of(l, c, destroy);
	if (c->s->active_constraint == c->c) c->s->active_constraint = NULL;
	wl_list_remove(&c->destroy.link);
	free(c);
}
static void new_constraint(struct wl_listener *l, void *data) {
	struct server *s = wl_container_of(l, s, new_constraint);
	struct wlr_pointer_constraint_v1 *pc = data;
	struct constraint *c = calloc(1, sizeof *c);
	c->c = pc; c->s = s;
	c->destroy.notify = constraint_destroy; wl_signal_add(&pc->events.destroy, &c->destroy);
	if (s->focused_surface == pc->surface) {
		if (s->active_constraint) wlr_pointer_constraint_v1_send_deactivated(s->active_constraint);
		s->active_constraint = pc;
		wlr_pointer_constraint_v1_send_activated(pc);
	}
}

/* ------------------------------------------------------------------ the pointer's look */
void cursor_reload(struct server *s, const char *theme, int size) {
	if (theme && *theme) snprintf(s->cursor_theme, sizeof s->cursor_theme, "%s", theme);
	if (size > 0) s->cursor_size = size;
	if (s->xcursor) wlr_xcursor_manager_destroy(s->xcursor);
	s->xcursor = wlr_xcursor_manager_create(*s->cursor_theme ? s->cursor_theme : NULL, s->cursor_size > 0 ? s->cursor_size : 24);
	setenv("XCURSOR_THEME", s->cursor_theme, true);
	char sz[16]; snprintf(sz, sizeof sz, "%d", s->cursor_size); setenv("XCURSOR_SIZE", sz, true);
	cursor_image = NULL;
	set_cursor_image(s, "default");
}

/* ------------------------------------------------------------------ typing text (Emoji & Symbols), pasting */
static void type_led(struct wlr_keyboard *kb, uint32_t leds) { (void)kb; (void)leds; }
static const struct wlr_keyboard_impl type_impl = { .name = "liquid-type", .led_update = type_led };

static void ensure_type_kb(struct server *s) {
	if (s->type_kb_ready) return;
	wlr_keyboard_init(&s->type_kb, &type_impl, "liquid-type");
	s->type_kb_ready = true;
}

static struct wlr_keyboard *real_keyboard(struct server *s) {
	if (wl_list_empty(&s->keyboards)) return NULL;
	struct keyboard *k = wl_container_of(s->keyboards.next, k, link);
	return k->wlr;
}

/**
 * Each character goes in as a key press: a keymap of LiquidDesktop's own is sent to the app with one key per
 * character (as wtype does), then the app's keyboard comes back. Any character works in any app.
 */
void type_text(struct server *s, const char *utf8) {
	if (!s->focused_surface) return;
	ensure_type_kb(s);
	uint32_t cps[256]; int n = 0;
	for (const unsigned char *p = (const unsigned char *)utf8; *p && n < 256;) {
		uint32_t c; int len;
		if (*p < 0x80) { c = *p; len = 1; } else if ((*p & 0xe0) == 0xc0) { c = *p & 0x1f; len = 2; } else if ((*p & 0xf0) == 0xe0) { c = *p & 0x0f; len = 3; } else { c = *p & 0x07; len = 4; }
		for (int i = 1; i < len; i++) { if (!p[i]) { len = i; break; } c = (c << 6) | (p[i] & 0x3f); }
		p += len;
		cps[n++] = c;
	}
	// one key per distinct character
	uint32_t uniq[256]; int nu = 0, keyof[256];
	for (int i = 0; i < n; i++) {
		int k = -1;
		for (int j = 0; j < nu; j++) if (uniq[j] == cps[i]) k = j;
		if (k < 0) { uniq[nu] = cps[i]; k = nu++; }
		keyof[i] = k;
	}
	size_t cap = 4096 + nu * 96;
	char *km = malloc(cap);
	size_t o = snprintf(km, cap, "xkb_keymap {\nxkb_keycodes \"liquid\" { minimum = 8; maximum = %d;\n", 9 + nu + 8);
	for (int j = 0; j < nu; j++) o += snprintf(km + o, cap - o, "<K%d> = %d;\n", j, 9 + j);
	o += snprintf(km + o, cap - o, "};\nxkb_types \"liquid\" { include \"complete\" };\nxkb_compatibility \"liquid\" { include \"complete\" };\nxkb_symbols \"liquid\" {\n");
	for (int j = 0; j < nu; j++) {
		xkb_keysym_t sym = xkb_utf32_to_keysym(uniq[j]);
		char name[64];
		if (uniq[j] == '\n') sym = XKB_KEY_Return;
		if (uniq[j] == '\t') sym = XKB_KEY_Tab;
		xkb_keysym_get_name(sym, name, sizeof name);
		o += snprintf(km + o, cap - o, "key <K%d> { [ %s ] };\n", j, name);
	}
	snprintf(km + o, cap - o, "};\n};\n");
	struct xkb_context *ctx = xkb_context_new(XKB_CONTEXT_NO_FLAGS);
	struct xkb_keymap *keymap = xkb_keymap_new_from_string(ctx, km, XKB_KEYMAP_FORMAT_TEXT_V1, XKB_KEYMAP_COMPILE_NO_FLAGS);
	free(km);
	if (!keymap) { xkb_context_unref(ctx); return; }
	wlr_keyboard_set_keymap(&s->type_kb, keymap);
	xkb_keymap_unref(keymap); xkb_context_unref(ctx);
	wlr_seat_set_keyboard(s->seat, &s->type_kb);
	struct wlr_keyboard_modifiers none = { 0 };
	wlr_seat_keyboard_notify_modifiers(s->seat, &none);
	uint32_t t = (uint32_t)now_ms();
	for (int i = 0; i < n; i++) {
		wlr_seat_keyboard_notify_key(s->seat, t, 1 + keyof[i], WL_KEYBOARD_KEY_STATE_PRESSED);
		wlr_seat_keyboard_notify_key(s->seat, t, 1 + keyof[i], WL_KEYBOARD_KEY_STATE_RELEASED);
	}
	struct wlr_keyboard *real = real_keyboard(s);
	if (real) { wlr_seat_set_keyboard(s->seat, real); wlr_seat_keyboard_notify_modifiers(s->seat, &real->modifiers); }
}

/** Clipboard History: Ctrl+V (Ctrl+Shift+V for terminals) in the focused app, whatever your keyboard layout. */
void paste_keys(struct server *s, bool shift) {
	if (!s->focused_surface) return;
	ensure_type_kb(s);
	struct xkb_context *ctx = xkb_context_new(XKB_CONTEXT_NO_FLAGS);
	struct xkb_rule_names us = { .layout = "us" };
	struct xkb_keymap *keymap = xkb_keymap_new_from_names(ctx, &us, XKB_KEYMAP_COMPILE_NO_FLAGS);
	if (!keymap) { xkb_context_unref(ctx); return; }
	wlr_keyboard_set_keymap(&s->type_kb, keymap);
	uint32_t ctrl = 1u << xkb_keymap_mod_get_index(keymap, XKB_MOD_NAME_CTRL), sh = 1u << xkb_keymap_mod_get_index(keymap, XKB_MOD_NAME_SHIFT);
	xkb_keymap_unref(keymap); xkb_context_unref(ctx);
	wlr_seat_set_keyboard(s->seat, &s->type_kb);
	struct wlr_keyboard_modifiers m = { .depressed = ctrl | (shift ? sh : 0) };
	uint32_t t = (uint32_t)now_ms();
	wlr_seat_keyboard_notify_modifiers(s->seat, &m);
	wlr_seat_keyboard_notify_key(s->seat, t, KEY_V, WL_KEYBOARD_KEY_STATE_PRESSED);
	wlr_seat_keyboard_notify_key(s->seat, t, KEY_V, WL_KEYBOARD_KEY_STATE_RELEASED);
	struct wlr_keyboard_modifiers none = { 0 };
	wlr_seat_keyboard_notify_modifiers(s->seat, &none);
	struct wlr_keyboard *real = real_keyboard(s);
	if (real) { wlr_seat_set_keyboard(s->seat, real); wlr_seat_keyboard_notify_modifiers(s->seat, &real->modifiers); }
}

/* ------------------------------------------------------------------ mouse & trackpad settings (libinput) */
struct pcfg { char name[128]; double speed, scroll; bool accel, natural, left, middle, tap, dwt, touch_natural; bool set; };
static struct pcfg all_cfg = { "*", 0, 1, true, false, false, false, true, true, false, false };
static struct pcfg dev_cfg[32]; static int ndev_cfg;

static bool is_touchpad(struct libinput_device *d) { return libinput_device_config_tap_get_finger_count(d) > 0; }

static void apply_pointer_config(struct server *s, struct wlr_input_device *dev) {
	(void)s;
	if (!wlr_input_device_is_libinput(dev)) return;
	struct libinput_device *d = wlr_libinput_get_device_handle(dev);
	if (!d) return;
	struct pcfg c = all_cfg;
	for (int i = 0; i < ndev_cfg; i++) if (!strcmp(dev_cfg[i].name, dev->name ? dev->name : "")) c = dev_cfg[i];
	if (!all_cfg.set && !c.set) return;   // nothing chosen yet: libinput's defaults
	bool touchpad = is_touchpad(d);
	if (libinput_device_config_accel_is_available(d)) {
		libinput_device_config_accel_set_speed(d, c.speed < -1 ? -1 : c.speed > 1 ? 1 : c.speed);
		libinput_device_config_accel_set_profile(d, c.accel ? LIBINPUT_CONFIG_ACCEL_PROFILE_ADAPTIVE : LIBINPUT_CONFIG_ACCEL_PROFILE_FLAT);
	}
	if (libinput_device_config_scroll_has_natural_scroll(d)) libinput_device_config_scroll_set_natural_scroll_enabled(d, touchpad ? c.touch_natural : c.natural);
	if (libinput_device_config_left_handed_is_available(d)) libinput_device_config_left_handed_set(d, c.left);
	if (libinput_device_config_middle_emulation_is_available(d)) libinput_device_config_middle_emulation_set_enabled(d, c.middle ? LIBINPUT_CONFIG_MIDDLE_EMULATION_ENABLED : LIBINPUT_CONFIG_MIDDLE_EMULATION_DISABLED);
	if (touchpad) {
		libinput_device_config_tap_set_enabled(d, c.tap ? LIBINPUT_CONFIG_TAP_ENABLED : LIBINPUT_CONFIG_TAP_DISABLED);
		if (libinput_device_config_dwt_is_available(d)) libinput_device_config_dwt_set_enabled(d, c.dwt ? LIBINPUT_CONFIG_DWT_ENABLED : LIBINPUT_CONFIG_DWT_DISABLED);
	}
}

void input_configure(struct server *s, const char *device, double speed, bool accel, bool natural, double scroll, bool left, bool middle, bool tap, bool dwt, bool touch_natural) {
	struct pcfg c = { "", speed, scroll, accel, natural, left, middle, tap, dwt, touch_natural, true };
	snprintf(c.name, sizeof c.name, "%s", device);
	if (!strcmp(device, "*")) { all_cfg = c; ndev_cfg = 0; }
	else {
		int i;
		for (i = 0; i < ndev_cfg; i++) if (!strcmp(dev_cfg[i].name, device)) break;
		if (i < 32) { dev_cfg[i] = c; if (i == ndev_cfg) ndev_cfg++; }
	}
	(void)scroll;   // (libinput has no scroll speed of its own; the distance stays its default)
	input_reapply_all(s);
}
void input_reapply_all(struct server *s) {
	struct pdev *p;
	wl_list_for_each(p, &pointers, link) apply_pointer_config(s, p->dev);
}

void input_devices_json(struct server *s, char *buf, size_t len) {
	(void)s;
	size_t n = snprintf(buf, len, "[");
	struct pdev *p;
	bool first = true;
	wl_list_for_each(p, &pointers, link) {
		if (p->dev->type != WLR_INPUT_DEVICE_POINTER) continue;
		struct libinput_device *d = wlr_input_device_is_libinput(p->dev) ? wlr_libinput_get_device_handle(p->dev) : NULL;
		char name[300]; json_str(name, sizeof name, p->dev->name ? p->dev->name : "Pointer");
		n += snprintf(buf + n, len - n, "%s{\"name\":%s,\"type\":\"%s\"}", first ? "" : ",", name, d && is_touchpad(d) ? "touchpad" : "mouse");
		first = false;
		if (n > len - 400) break;
	}
	snprintf(buf + n, len - n, "]");
}

/* ------------------------------------------------------------------ set-up */
static void new_virtual_keyboard(struct wl_listener *l, void *data) {
	struct server *s = wl_container_of(l, s, new_virtual_keyboard);
	struct wlr_virtual_keyboard_v1 *vk = data;
	add_keyboard(s, &vk->keyboard, true);
	uint32_t caps = WL_SEAT_CAPABILITY_POINTER | WL_SEAT_CAPABILITY_KEYBOARD;
	wlr_seat_set_capabilities(s->seat, caps);
}

static void on_motion_for_drag(struct wl_listener *l, void *data);
static struct wl_listener drag_motion;

void input_init(struct server *s) {
	wl_list_init(&pointers);
	s->seat = wlr_seat_create(s->display, "seat0");
	// a pointer from the start, mouse or not: there is always a cursor (and a headless test session clicks with testclick)
	wlr_seat_set_capabilities(s->seat, WL_SEAT_CAPABILITY_POINTER);
	s->seat->data = s;
	s->cursor = wlr_cursor_create();
	wlr_cursor_attach_output_layout(s->cursor, s->layout);
	const char *theme = getenv("XCURSOR_THEME"), *size = getenv("XCURSOR_SIZE");
	cursor_reload(s, theme ? theme : "", size ? atoi(size) : 24);
	s->new_input.notify = new_input; wl_signal_add(&s->backend->events.new_input, &s->new_input);
	s->cursor_motion.notify = cursor_motion; wl_signal_add(&s->cursor->events.motion, &s->cursor_motion);
	s->cursor_motion_absolute.notify = cursor_motion_absolute; wl_signal_add(&s->cursor->events.motion_absolute, &s->cursor_motion_absolute);
	s->cursor_button.notify = cursor_button; wl_signal_add(&s->cursor->events.button, &s->cursor_button);
	s->cursor_axis.notify = cursor_axis; wl_signal_add(&s->cursor->events.axis, &s->cursor_axis);
	s->cursor_frame.notify = cursor_frame; wl_signal_add(&s->cursor->events.frame, &s->cursor_frame);
	drag_motion.notify = on_motion_for_drag; wl_signal_add(&s->cursor->events.motion, &drag_motion);
	s->request_cursor.notify = request_cursor; wl_signal_add(&s->seat->events.request_set_cursor, &s->request_cursor);
	s->request_set_selection.notify = set_selection; wl_signal_add(&s->seat->events.request_set_selection, &s->request_set_selection);
	s->request_set_primary_selection.notify = set_primary; wl_signal_add(&s->seat->events.request_set_primary_selection, &s->request_set_primary_selection);
	selection_changed.notify = on_selection_changed; wl_signal_add(&s->seat->events.set_selection, &selection_changed);
	s->request_start_drag.notify = request_start_drag; wl_signal_add(&s->seat->events.request_start_drag, &s->request_start_drag);
	s->start_drag.notify = start_drag; wl_signal_add(&s->seat->events.start_drag, &s->start_drag);
	s->new_constraint.notify = new_constraint; wl_signal_add(&s->constraints->events.new_constraint, &s->new_constraint);
	struct wlr_cursor_shape_manager_v1 *shapes = wlr_cursor_shape_manager_v1_create(s->display, 1);
	s->request_cursor_shape.notify = request_cursor_shape; wl_signal_add(&shapes->events.request_set_shape, &s->request_cursor_shape);
	struct wlr_virtual_keyboard_manager_v1 *vk = wlr_virtual_keyboard_manager_v1_create(s->display);
	s->new_virtual_keyboard.notify = new_virtual_keyboard; wl_signal_add(&vk->events.new_virtual_keyboard, &s->new_virtual_keyboard);
	const char *rt = getenv("XDG_RUNTIME_DIR");
	snprintf(clip_dir, sizeof clip_dir, "%s", rt ? rt : "/tmp");
	s->last_input_ms = now_ms();
}
static void on_motion_for_drag(struct wl_listener *l, void *data) { (void)l; (void)data; }
void input_drag_follow(struct server *s) { move_drag_icon(s); }
