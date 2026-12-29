// Greeter mode (liquid-compositor --greeter): the compositor the login screen runs in, in place of cage, so the
// boot screen, the login screen and the desktop hand over to each other without a flash (Lumen's docs/boot.md):
//   - the monitors are left as the boot screen (Plymouth) left them, picture and all, until the login screen has
//     drawn its first frame; then each is turned on with that frame in the same commit, so no black frame comes in
//     between. If nothing has drawn after a few seconds they're turned on anyway;
//   - each keeps the mode it already has (wlroots reads the one the boot screen set): the same mode again, so the
//     driver has no reason to change it, where it can avoid that (a "fastset");
//   - there's no window manager: every window fills the main monitor, full screen, and is focused.
// "Has drawn": while the monitors are off nothing asks the windows for frames, so the compositor does it itself;
// LiquidDesktop's login screen (main/login/greeter.js) then says it's ready in its title, once the picture is in
// its frames; any other login screen counts once a frame covers the monitor.
// session/liquid-desktop-greeter --compositor starts it.
#include "liquid.h"

#define WAIT_FIRST_MS 8000   // nothing has drawn yet
#define WAIT_MAPPED_MS 1500  // a window is up but hasn't drawn at the full size (or said it's ready)
#define PUMP_MS 16           // frames asked for while the monitors are off
#define OURS "LiquidDesktop Login"
#define READY "[ready]"

/** Where the login screen goes: the main monitor, at the size it will have once it's on. */
void greeter_box(struct server *s, struct wlr_box *b) {
	*b = (struct wlr_box){ 0, 0, 1280, 800 };
	// (primary_output() only counts monitors that are on, and while we wait none is)
	struct output *o = primary_output(s), *it;
	if (!o) wl_list_for_each(it, &s->outputs, link) { if (it->primary) { o = it; break; } if (!o) o = it; }
	if (!o) return;
	if (o->wlr->enabled) { wlr_output_layout_get_box(s->layout, o->wlr, b); return; }
	int w = o->greeter_w > 0 ? o->greeter_w : o->wlr->width, h = o->greeter_h > 0 ? o->greeter_h : o->wlr->height;
	double scale = o->greeter_scale > 0 ? o->greeter_scale : 1;
	if (w > 0 && h > 0) { b->width = (int)(w / scale); b->height = (int)(h / scale); }
}

// the state that turns a monitor on: the mode it already has, else its preferred one, else its own size (headless)
static void turn_on_state(struct output *o, struct wlr_output_state *st) {
	struct wlr_output *wo = o->wlr;
	wlr_output_state_set_enabled(st, true);
	if (o->greeter_w > 0) wlr_output_state_set_custom_mode(st, o->greeter_w, o->greeter_h, 0);   // a test monitor
	else if (wo->current_mode) wlr_output_state_set_mode(st, wo->current_mode);
	else if (wlr_output_preferred_mode(wo)) wlr_output_state_set_mode(st, wlr_output_preferred_mode(wo));
	else if (wo->width > 0 && wo->height > 0) wlr_output_state_set_custom_mode(st, wo->width, wo->height, wo->refresh);
	if (o->greeter_scale > 1) wlr_output_state_set_scale(st, o->greeter_scale);
}

/** Turn the monitors on, each with the scene as it is now (the login screen's first frame). */
void greeter_reveal(struct server *s, const char *why) {
	if (!s->greeter_waiting) return;
	s->greeter_waiting = false;
	if (s->greeter_timer) { wl_event_source_remove(s->greeter_timer); s->greeter_timer = NULL; }
	if (s->greeter_pump) { wl_event_source_remove(s->greeter_pump); s->greeter_pump = NULL; }
	wlr_log(WLR_INFO, "greeter: turning the screens on (%s)", why);
	struct output *o;
	wl_list_for_each(o, &s->outputs, link) {
		if (!o->greeter_off) continue;
		o->greeter_off = false;
		struct wlr_output_state st;
		wlr_output_state_init(&st);
		turn_on_state(o, &st);
		bool ok = wlr_scene_output_build_state(o->scene_output, &st, NULL) && wlr_output_test_state(o->wlr, &st) && wlr_output_commit_state(o->wlr, &st);
		wlr_log(WLR_INFO, "greeter: %s on at %dx%d, scale %.2f: %s", o->wlr->name, o->wlr->width, o->wlr->height, o->wlr->scale, ok ? "with the first frame" : "refused");
		wlr_output_state_finish(&st);
		// (refused, e.g. the frame and the mode together: the usual way, a mode that works and the next frame)
		if (!ok) { wlr_log(WLR_INFO, "greeter: %s refused the first frame with its mode, turning it on the usual way", o->wlr->name); output_turn_on(o->wlr); }
	}
	layer_arrange(s);
}

static int on_timeout(void *data) {
	struct server *s = data;
	s->greeter_timer = NULL;
	greeter_reveal(s, "nothing drew in time");
	return 0;
}

// the windows' next frames, with no monitor on to ask for them (or they'd stop at their first: a plain background)
static void frame_done(struct wlr_scene_buffer *buf, int sx, int sy, void *data) {
	struct wlr_scene_surface *ss = wlr_scene_surface_try_from_buffer(buf);
	if (ss) wlr_surface_send_frame_done(ss->surface, data);
}
static int on_pump(void *data) {
	struct server *s = data;
	struct timespec now;
	clock_gettime(CLOCK_MONOTONIC, &now);
	wlr_scene_node_for_each_buffer(&s->scene->tree.node, frame_done, &now);
	if (s->greeter_pump) wl_event_source_timer_update(s->greeter_pump, PUMP_MS);
	return 0;
}

static const char *title_of(struct view *v) { return v->xdg && v->xdg->title ? v->xdg->title : ""; }

/** A window of the login screen committed: on with the screens once it covers the main monitor. */
void greeter_commit(struct view *v, int w, int h) {
	struct server *s = v->server;
	if (!s->greeter_waiting || !v->mapped || !v->surface || !v->surface->buffer) return;
	struct wlr_box b; greeter_box(s, &b);
	// (ours says when it's ready instead: greeter_title)
	if (w >= b.width && h >= b.height && strncmp(title_of(v), OURS, strlen(OURS)) != 0) { greeter_reveal(s, "the login screen drew"); return; }
	// up, but not (yet) the full size: not much longer
	if (s->greeter_timer && !s->greeter_mapped) { s->greeter_mapped = true; wl_event_source_timer_update(s->greeter_timer, WAIT_MAPPED_MS); }
}

/** LiquidDesktop's login screen has the wallpaper in its frames: on with the screens. */
void greeter_title(struct view *v) {
	if (v->mapped && strstr(title_of(v), READY)) greeter_reveal(v->server, "the login screen drew");
}

void greeter_init(struct server *s) {
	if (!s->greeter) return;
	s->greeter_waiting = true;
	s->greeter_timer = wl_event_loop_add_timer(s->loop, on_timeout, s);
	wl_event_source_timer_update(s->greeter_timer, WAIT_FIRST_MS);
	s->greeter_pump = wl_event_loop_add_timer(s->loop, on_pump, s);
	wl_event_source_timer_update(s->greeter_pump, PUMP_MS);
}
