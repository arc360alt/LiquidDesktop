// Monitors: turning them on, the layout they're in, their configuration (Settings › Displays, through the window
// manager; or wlr-randr and kanshi through wlr-output-management), screen sleep, and screenshots for the socket.
//
// A new monitor is switched on at its preferred mode to the right of the others; the window manager then puts
// your saved layout on it (main/hardware/displays.js). LIQUID_FAKE_MONITORS ("1280x800+0+0,1280x800+1280+0") gives
// a nested or headless compositor several monitors, for trying multi-monitor support without any.
#include "liquid.h"
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <time.h>
#include <drm_fourcc.h>
#include <wlr/backend/headless.h>
#include <wlr/backend/multi.h>
#include <wlr/backend/wayland.h>
#include <wlr/backend/x11.h>
#include <wlr/types/wlr_output_management_v1.h>
#include <wlr/types/wlr_tearing_control_v1.h>
#include <wlr/render/color.h>

static void announce_outputs(struct server *s);
static void update_manager(struct server *s);

static void write_raw(const char *path, const uint8_t *px, int w, int h, int stride) {
	FILE *f = fopen(path, "wb");
	if (!f) return;
	for (int y = 0; y < h; y++) fwrite(px + (size_t)y * stride, 1, (size_t)w * 4, f);
	fclose(f);
}

/* ------------------------------------------------------------------ Game Mode and Night Shift in a frame */
// the game full screen on this monitor, if Game Mode has one
static struct view *game_on(struct output *o) {
	struct server *s = o->server;
	struct view *v = s->game_view ? view_by_id(s, s->game_view) : NULL;
	if (!v || !v->mapped || !v->surface) return NULL;
	struct wlr_output *at = wlr_output_layout_output_at(s->layout, v->x + v->w / 2.0, v->y + v->h / 2.0);
	return at == o->wlr ? v : NULL;
}
// a game that asked to show each frame at once (tearing) rather than wait for the screen's refresh
static bool game_tears(struct output *o) {
	struct server *s = o->server;
	if (!s->game_tearing || !s->tearing) return false;
	struct view *v = game_on(o);
	return v && wlr_tearing_control_manager_v1_surface_hint_from_surface(s->tearing, v->surface) == WP_TEARING_CONTROL_V1_PRESENTATION_HINT_ASYNC;
}
// a frame with what plain wlr_scene_output_commit can't do: a Night Shift gamma table, variable refresh, tearing.
// Each is tried and dropped if the monitor refuses it, so the frame always goes out.
static void commit_with_extras(struct output *o) {
	struct wlr_scene_output *so = o->scene_output;
	bool night = o->night_dirty, vrr = o->vrr_dirty, tear = game_tears(o);
	if (!night && !vrr && !wlr_scene_output_needs_frame(so)) return;
	struct wlr_output_state st;
	wlr_output_state_init(&st);
	if (!wlr_scene_output_build_state(so, &st, NULL)) { wlr_output_state_finish(&st); return; }
	if (night) {
		nightshift_apply(o, &st);
		if ((st.committed & WLR_OUTPUT_STATE_COLOR_TRANSFORM) && !wlr_output_test_state(o->wlr, &st)) {
			st.committed &= ~WLR_OUTPUT_STATE_COLOR_TRANSFORM;
			wlr_color_transform_unref(st.color_transform); st.color_transform = NULL;
			nightshift_failed(o);
		}
	}
	if (vrr) {
		o->vrr_dirty = false;
		if (o->wlr->adaptive_sync_supported || o->vrr_on == false) {
			wlr_output_state_set_adaptive_sync_enabled(&st, o->vrr_on);
			if (!wlr_output_test_state(o->wlr, &st)) st.committed &= ~WLR_OUTPUT_STATE_ADAPTIVE_SYNC_ENABLED;
		}
	}
	if (tear) {
		st.tearing_page_flip = true;
		if (!wlr_output_test_state(o->wlr, &st)) st.tearing_page_flip = false;
	}
	if (!wlr_output_commit_state(o->wlr, &st) && st.tearing_page_flip) {
		st.tearing_page_flip = false;
		wlr_output_commit_state(o->wlr, &st);
	}
	wlr_output_state_finish(&st);
}

/** Game Mode (gamemode ID VRR TEARING; ID 0: none): the monitors under the game get variable refresh. */
void output_game_mode(struct server *s) {
	struct output *o;
	wl_list_for_each(o, &s->outputs, link) {
		bool want = s->game_vrr && game_on(o);
		if (want != o->vrr_on) { o->vrr_on = want; o->vrr_dirty = true; wlr_output_schedule_frame(o->wlr); }
	}
}

static void output_frame(struct wl_listener *l, void *data) {
	struct output *o = wl_container_of(l, o, frame);
	struct wlr_scene_output *so = o->scene_output;
	if (!so) return;
	if (!o->capture_path) {
		if (o->night_dirty || o->vrr_dirty || game_tears(o)) commit_with_extras(o);
		else wlr_scene_output_commit(so, NULL);
	} else {
		// a screenshot was asked for: this frame is drawn in full and read back before it goes to the screen
		struct wlr_output_state st;
		wlr_output_state_init(&st);
		if (wlr_scene_output_build_state(so, &st, NULL) && st.buffer) {
			struct wlr_texture *tex = wlr_texture_from_buffer(o->server->renderer, st.buffer);
			int w = st.buffer->width, h = st.buffer->height;
			uint8_t *px = tex ? malloc((size_t)w * h * 4) : NULL;
			bool ok = px && wlr_texture_read_pixels(tex, &(struct wlr_texture_read_pixels_options){ .data = px, .format = DRM_FORMAT_ARGB8888, .stride = w * 4 });
			if (ok) write_raw(o->capture_path, px, w, h, w * 4);
			free(px);
			if (tex) wlr_texture_destroy(tex);
			ipc_reply_to(o->server, o->capture_client, "{\"re\":%d,\"ok\":%s,\"w\":%d,\"h\":%d}", o->capture_seq, ok ? "true" : "false", w, h);
			free(o->capture_path); o->capture_path = NULL;
			wlr_output_commit_state(o->wlr, &st);
		} else {
			// nothing to draw yet: try again next frame
			wlr_damage_ring_add_whole(&so->damage_ring);
			wlr_output_schedule_frame(o->wlr);
		}
		wlr_output_state_finish(&st);
	}
	struct timespec now;
	clock_gettime(CLOCK_MONOTONIC, &now);
	wlr_scene_output_send_frame_done(so, &now);
}

void output_capture(struct server *s, struct output *o, const char *path, int seq) {
	free(o->capture_path);
	o->capture_path = strdup(path);
	o->capture_seq = seq;
	o->capture_client = ipc_current_client(s);
	wlr_damage_ring_add_whole(&o->scene_output->damage_ring);
	wlr_output_schedule_frame(o->wlr);
}

static void output_request_state(struct wl_listener *l, void *data) {
	// a nested compositor's window was resized: its "monitor" follows
	struct output *o = wl_container_of(l, o, request_state);
	const struct wlr_output_event_request_state *ev = data;
	wlr_output_commit_state(o->wlr, ev->state);
	announce_outputs(o->server);
}

static void output_destroy(struct wl_listener *l, void *data) {
	struct output *o = wl_container_of(l, o, destroy);
	struct server *s = o->server;
	wl_list_remove(&o->frame.link); wl_list_remove(&o->request_state.link); wl_list_remove(&o->destroy.link);
	wl_list_remove(&o->link);
	bool was_primary = o->primary;
	free(o->capture_path);
	if (o->veil) wlr_scene_node_destroy(&o->veil->node);
	free(o);
	if (was_primary) { struct output *p = primary_output(s); if (p) p->primary = true; }
	layer_arrange(s);
	announce_outputs(s);
}

// to the right of every monitor that's on, lined up with the top
static int right_edge(struct server *s, struct output *except) {
	int right = 0;
	struct output *o;
	wl_list_for_each(o, &s->outputs, link) {
		if (o == except || !o->wlr->enabled) continue;
		struct wlr_box b; wlr_output_layout_get_box(s->layout, o->wlr, &b);
		if (b.x + b.width > right) right = b.x + b.width;
	}
	return right;
}

// a scale for very dense panels, until Settings › Displays says otherwise
static bool dense(struct wlr_output *wo, struct wlr_output_mode *mode) { return wo->phys_width > 0 && mode && (double)mode->width / (wo->phys_width / 25.4) > 180; }

/** Turn a monitor on at its preferred mode (or any it takes). */
void output_turn_on(struct wlr_output *wo) {
	struct wlr_output_state st;
	wlr_output_state_init(&st);
	wlr_output_state_set_enabled(&st, true);
	struct wlr_output_mode *mode = wlr_output_preferred_mode(wo);
	if (mode) wlr_output_state_set_mode(&st, mode);
	if (dense(wo, mode)) wlr_output_state_set_scale(&st, 2);
	if (!wlr_output_commit_state(wo, &st)) {
		// the preferred mode didn't take (a driver refusing it): try the others, then give up on this monitor
		struct wlr_output_mode *m;
		bool ok = false;
		wl_list_for_each(m, &wo->modes, link) { wlr_output_state_set_mode(&st, m); if (wlr_output_test_state(wo, &st) && wlr_output_commit_state(wo, &st)) { ok = true; break; } }
		if (!ok) wlr_log(WLR_ERROR, "output %s: no mode works", wo->name);
	}
	wlr_output_state_finish(&st);
}

static void new_output(struct wl_listener *l, void *data) {
	struct server *s = wl_container_of(l, s, new_output);
	struct wlr_output *wo = data;
	wlr_output_init_render(wo, s->allocator, s->renderer);
	struct output *o = calloc(1, sizeof *o);
	// the login screen (greeter.c): left as the boot screen left it until there's a frame to show
	if (s->greeter_waiting) {
		o->greeter_off = true;
		o->greeter_scale = dense(wo, wo->current_mode ? wo->current_mode : wlr_output_preferred_mode(wo)) ? 2 : 1;
	} else output_turn_on(wo);
	o->server = s; o->wlr = wo;
	wo->data = o;
	o->frame.notify = output_frame; wl_signal_add(&wo->events.frame, &o->frame);
	o->request_state.notify = output_request_state; wl_signal_add(&wo->events.request_state, &o->request_state);
	o->destroy.notify = output_destroy; wl_signal_add(&wo->events.destroy, &o->destroy);
	bool first = wl_list_empty(&s->outputs);
	wl_list_insert(s->outputs.prev, &o->link);
	o->primary = first;
	struct wlr_output_layout_output *lo = wlr_output_layout_add(s->layout, wo, right_edge(s, o), 0);
	o->scene_output = wlr_scene_output_create(s->scene, wo);
	wlr_scene_output_layout_add_output(s->scene_layout, lo, o->scene_output);
	o->night_dirty = s->night_k != 0;   // (Night Shift on already: this monitor too)
	layer_arrange(s);
	announce_outputs(s);
}

static void layout_change(struct wl_listener *l, void *data) {
	struct server *s = wl_container_of(l, s, layout_change);
	update_manager(s);
	nightshift_layout(s);
	view_set_locked(s, s->locked);   // (the lock's cover follows the monitors)
}

/* ------------------------------------------------------------------ describing them */
static const char *transform_deg(enum wl_output_transform t) {
	switch (t) { case WL_OUTPUT_TRANSFORM_90: return "90"; case WL_OUTPUT_TRANSFORM_180: return "180"; case WL_OUTPUT_TRANSFORM_270: return "270"; default: return "0"; }
}

void outputs_json(struct server *s, char *buf, size_t len) {
	size_t n = 0;
	n += snprintf(buf + n, len - n, "[");
	struct output *o;
	bool firsto = true;
	wl_list_for_each(o, &s->outputs, link) {
		struct wlr_output *w = o->wlr;
		struct wlr_box b = { 0 };
		if (w->enabled) wlr_output_layout_get_box(s->layout, w, &b);
		char name[160], label[400], make[200];
		json_str(name, sizeof name, w->name);
		snprintf(make, sizeof make, "%s%s%s", w->make ? w->make : "", w->make && w->model ? " " : "", w->model ? w->model : "");
		json_str(label, sizeof label, *make ? make : (w->description ? w->description : w->name));
		n += snprintf(buf + n, len - n, "%s{\"name\":%s,\"label\":%s,\"enabled\":%s,\"primary\":%s,\"x\":%d,\"y\":%d,\"lw\":%d,\"lh\":%d,"
			"\"width\":%d,\"height\":%d,\"refresh\":%.2f,\"scale\":%.3f,\"rotation\":%s,\"physW\":%d,\"physH\":%d,\"modes\":[",
			firsto ? "" : ",", name, label, w->enabled ? "true" : "false", o->primary ? "true" : "false", b.x, b.y, b.width, b.height,
			w->width, w->height, w->refresh / 1000.0, w->scale, transform_deg(w->transform), w->phys_width, w->phys_height);
		firsto = false;
		struct wlr_output_mode *m;
		bool firstm = true;
		wl_list_for_each(m, &w->modes, link) {
			if (n > len - 200) break;
			n += snprintf(buf + n, len - n, "%s[%d,%d,%.2f%s]", firstm ? "" : ",", m->width, m->height, m->refresh / 1000.0, m->preferred ? ",1" : "");
			firstm = false;
		}
		// a nested or headless "monitor" has no list of modes: its current size is the one
		if (firstm) n += snprintf(buf + n, len - n, "[%d,%d,%.2f,1]", w->width, w->height, w->refresh / 1000.0);
		n += snprintf(buf + n, len - n, "]}");
		if (n > len - 300) break;
	}
	snprintf(buf + n, len - n, "]");
}

static void announce_outputs(struct server *s) {
	update_manager(s);
	if (!wm_connected(s)) return;
	static char buf[65536];
	outputs_json(s, buf, sizeof buf);
	ipc_send(s, "{\"ev\":\"outputs\",\"outputs\":%s}", buf);
}

/* ------------------------------------------------------------------ changing them */
static struct output *output_named(struct server *s, const char *name) {
	struct output *o;
	wl_list_for_each(o, &s->outputs, link) if (strcmp(o->wlr->name, name) == 0) return o;
	return NULL;
}

/**
 * Every monitor at once, in one atomic commit (one mode set for the whole layout):
 *   "NAME enabled w h refresh x y scale rotation primary;NAME …"   refresh in Hz (0: any), rotation in degrees
 */
bool output_configure(struct server *s, const char *spec, char *err, size_t errlen) {
	char *copy = strdup(spec), *save = NULL;
	struct wlr_backend_output_state states[16];
	struct { struct output *o; int x, y; bool primary, enabled; } place[16];
	int n = 0;
	for (char *part = strtok_r(copy, ";", &save); part && n < 16; part = strtok_r(NULL, ";", &save)) {
		char name[64]; int en = 1, w = 0, h = 0, x = 0, y = 0, rot = 0, prim = 0; double hz = 0, scale = 1;
		if (sscanf(part, "%63s %d %d %d %lf %d %d %lf %d %d", name, &en, &w, &h, &hz, &x, &y, &scale, &rot, &prim) < 2) continue;
		struct output *o = output_named(s, name);
		if (!o) continue;
		struct wlr_output_state *st = &states[n].base;
		states[n].output = o->wlr;
		wlr_output_state_init(st);
		wlr_output_state_set_enabled(st, en);
		if (en) {
			struct wlr_output_mode *m, *best = NULL;
			wl_list_for_each(m, &o->wlr->modes, link) {
				if (m->width != w || m->height != h) continue;
				if (!best || (hz > 0 ? abs(m->refresh - (int)(hz * 1000)) < abs(best->refresh - (int)(hz * 1000)) : m->refresh > best->refresh)) best = m;
			}
			if (best) wlr_output_state_set_mode(st, best);
			else if (w > 0 && h > 0) wlr_output_state_set_custom_mode(st, w, h, (int)(hz * 1000));
			if (scale >= 0.5 && scale <= 4) wlr_output_state_set_scale(st, scale);
			enum wl_output_transform t = rot == 90 ? WL_OUTPUT_TRANSFORM_90 : rot == 180 ? WL_OUTPUT_TRANSFORM_180 : rot == 270 ? WL_OUTPUT_TRANSFORM_270 : WL_OUTPUT_TRANSFORM_NORMAL;
			wlr_output_state_set_transform(st, t);
		}
		place[n].o = o; place[n].x = x; place[n].y = y; place[n].primary = prim; place[n].enabled = en;
		n++;
	}
	free(copy);
	if (!n) { snprintf(err, errlen, "no such display"); return false; }
	bool ok = wlr_backend_test(s->backend, states, n) && wlr_backend_commit(s->backend, states, n);
	if (!ok) snprintf(err, errlen, "the displays refused that configuration");
	else {
		bool any_primary = false;
		for (int i = 0; i < n; i++) if (place[i].enabled && place[i].primary) any_primary = true;
		for (int i = 0; i < n; i++) {
			if (place[i].enabled) wlr_output_layout_add(s->layout, place[i].o->wlr, place[i].x, place[i].y);
			else wlr_output_layout_remove(s->layout, place[i].o->wlr);
			if (any_primary) place[i].o->primary = place[i].enabled && place[i].primary;
		}
		if (!primary_output(s) || !primary_output(s)->primary) { struct output *p = primary_output(s); if (p) p->primary = true; }
	}
	for (int i = 0; i < n; i++) wlr_output_state_finish(&states[i].base);
	layer_arrange(s);
	announce_outputs(s);
	return ok;
}

/** Screen sleep (main/session/idle.js): every monitor off, or back on. */
void outputs_set_power(struct server *s, bool on) {
	struct output *o;
	s->screens_off = !on;
	wl_list_for_each(o, &s->outputs, link) {
		if (!wlr_output_layout_get(s->layout, o->wlr)) continue;   // one you turned off stays off
		struct wlr_output_state st;
		wlr_output_state_init(&st);
		wlr_output_state_set_enabled(&st, on);
		wlr_output_commit_state(o->wlr, &st);
		wlr_output_state_finish(&st);
	}
}

/* ------------------------------------------------------------------ wlr-output-management (wlr-randr, kanshi) */
static void update_manager(struct server *s) {
	if (!s->output_manager) return;
	struct wlr_output_configuration_v1 *cfg = wlr_output_configuration_v1_create();
	struct output *o;
	wl_list_for_each(o, &s->outputs, link) {
		struct wlr_output_configuration_head_v1 *h = wlr_output_configuration_head_v1_create(cfg, o->wlr);
		struct wlr_box b;
		wlr_output_layout_get_box(s->layout, o->wlr, &b);
		h->state.enabled = o->wlr->enabled && !wlr_box_empty(&b);
		h->state.x = b.x; h->state.y = b.y;
	}
	wlr_output_manager_v1_set_configuration(s->output_manager, cfg);
}
static void manager_apply(struct server *s, struct wlr_output_configuration_v1 *cfg, bool test) {
	size_t n = 0;
	struct wlr_backend_output_state *states = wlr_output_configuration_v1_build_state(cfg, &n);
	bool ok = states && wlr_backend_test(s->backend, states, n);
	if (ok && !test) {
		ok = wlr_backend_commit(s->backend, states, n);
		struct wlr_output_configuration_head_v1 *h;
		if (ok) wl_list_for_each(h, &cfg->heads, link) {
			if (h->state.enabled) wlr_output_layout_add(s->layout, h->state.output, h->state.x, h->state.y);
			else wlr_output_layout_remove(s->layout, h->state.output);
		}
	}
	for (size_t i = 0; i < n; i++) wlr_output_state_finish(&states[i].base);
	free(states);
	if (ok) wlr_output_configuration_v1_send_succeeded(cfg); else wlr_output_configuration_v1_send_failed(cfg);
	wlr_output_configuration_v1_destroy(cfg);
	if (!test) { layer_arrange(s); announce_outputs(s); }
}
static void on_manager_apply(struct wl_listener *l, void *data) { struct server *s = wl_container_of(l, s, output_manager_apply); manager_apply(s, data, false); }
static void on_manager_test(struct wl_listener *l, void *data) { struct server *s = wl_container_of(l, s, output_manager_test); manager_apply(s, data, true); }

/* ------------------------------------------------------------------ pretend monitors, for testing */
struct fake_ctx { struct server *s; int w, h; struct wlr_output *made; };
static void make_fake(struct wlr_backend *b, void *data) {
	struct fake_ctx *c = data;
	if (c->made) return;
	if (wlr_backend_is_headless(b)) c->made = wlr_headless_add_output(b, c->w, c->h);
	else if (wlr_backend_is_wl(b)) c->made = wlr_wl_output_create(b);
	else if (wlr_backend_is_x11(b)) c->made = wlr_x11_output_create(b);
}
static void fake_monitors(struct server *s) {
	const char *spec = getenv("LIQUID_FAKE_MONITORS");
	if (!spec || !*spec || spec[0] == '@') return;
	char *copy = strdup(spec), *save = NULL;
	struct output *existing = NULL;
	if (!wl_list_empty(&s->outputs)) existing = wl_container_of(s->outputs.next, existing, link);
	int i = 0;
	for (char *p = strtok_r(copy, ", ", &save); p; p = strtok_r(NULL, ", ", &save), i++) {
		bool prim = *p == '*'; if (prim) p++;
		int w, h, x, y;
		if (sscanf(p, "%dx%d+%d+%d", &w, &h, &x, &y) != 4) continue;
		struct wlr_output *wo = NULL;
		if (i == 0 && existing) wo = existing->wlr;
		else {
			struct fake_ctx c = { s, w, h, NULL };
			if (wlr_backend_is_multi(s->backend)) wlr_multi_for_each_backend(s->backend, make_fake, &c); else make_fake(s->backend, &c);
			wo = c.made;
		}
		if (!wo) continue;
		struct output *fo = wo->data;
		// (the login screen's compositor: it waits for the first frame like a real monitor, at this size)
		if (fo && fo->greeter_off) { fo->greeter_w = w; fo->greeter_h = h; }
		else {
			struct wlr_output_state st;
			wlr_output_state_init(&st);
			wlr_output_state_set_enabled(&st, true);
			wlr_output_state_set_custom_mode(&st, w, h, 0);
			wlr_output_commit_state(wo, &st);
			wlr_output_state_finish(&st);
		}
		wlr_output_layout_add(s->layout, wo, x, y);
		struct output *o = wo->data;
		if (o && prim) { struct output *q; wl_list_for_each(q, &s->outputs, link) q->primary = false; o->primary = true; }
	}
	free(copy);
	announce_outputs(s);
}
static int fake_later(void *data) { fake_monitors(data); return 0; }

void output_init(struct server *s) {
	s->layout = wlr_output_layout_create(s->display);
	s->scene_layout = wlr_scene_attach_output_layout(s->scene, s->layout);
	s->new_output.notify = new_output;
	wl_signal_add(&s->backend->events.new_output, &s->new_output);
	s->layout_change.notify = layout_change;
	wl_signal_add(&s->layout->events.change, &s->layout_change);
	s->output_manager = wlr_output_manager_v1_create(s->display);
	s->output_manager_apply.notify = on_manager_apply;
	wl_signal_add(&s->output_manager->events.apply, &s->output_manager_apply);
	s->output_manager_test.notify = on_manager_test;
	wl_signal_add(&s->output_manager->events.test, &s->output_manager_test);
	if (getenv("LIQUID_FAKE_MONITORS")) wl_event_source_timer_update(wl_event_loop_add_timer(s->loop, fake_later, s), 50);
}
