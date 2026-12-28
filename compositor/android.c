// Android (Waydroid) windows. With Waydroid's multi-window mode every Android app is a Wayland window of its own —
// but each one is as big as the whole Android screen, with the app drawn as sub-surfaces at its place on it, a soft
// shadow around it and Android's own caption (back, minimise, close) across its top. So an Android window is shown
// as just the app: cropped to its solid pixels, without the caption (LiquidDesktop's title bar does that job), and
// zoomed rather than resized (asking Waydroid to resize would resize the whole Android screen). Resizing the window
// changes the zoom, which is remembered per app (main/apps/android.js keeps it).
//
// Android's on-screen keyboard window ("InputMethod") is never shown, and Android's whole desktop (the "Waydroid"
// window) only when it was asked for (Open Android, the Waydroid icon): Waydroid falls back to it for a while when
// the last app closes. Ported from liquid-wl-bridge, which did this when the session was X11.
#include "liquid.h"
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <time.h>
#include <drm_fourcc.h>
#include <wlr/types/wlr_compositor.h>
#include <wlr/types/wlr_subcompositor.h>

#define ZOOM_MIN 0.35
#define ZOOM_MAX 3.0
#define FRAME_TITLE 38
#define FIT_MARGIN 16

struct solid { struct wlr_surface *surface; int w, h; struct wlr_box box; int64_t tried; };
struct abuf { struct wlr_surface *surface; struct wlr_scene_buffer *node; uint32_t seq; bool seen; };

struct android {
	struct view *v;
	struct wlr_box content;            // the part of the Android screen shown, in the toplevel surface's coordinates
	struct wlr_box pending; int64_t pending_since;
	double zoom, applied;
	struct solid solid[16];
	struct abuf bufs[24]; int nbufs;
	bool has_content;
	int64_t created_ms;
	struct wlr_output *entered;
};

static struct { char app[128]; double zoom; } zooms[64];
static double zoom_for(const char *app) {
	for (int i = 0; i < 64; i++) if (app && zooms[i].app[0] && !strcmp(zooms[i].app, app)) return zooms[i].zoom;
	return 1.0;
}
void android_set_zoom(struct server *s, const char *app, double z) {
	(void)s;
	if (!app || !*app || z <= 0) return;
	int slot = -1;
	for (int i = 0; i < 64 && slot < 0; i++) if (!strcmp(zooms[i].app, app)) slot = i;
	for (int i = 0; i < 64 && slot < 0; i++) if (!zooms[i].app[0]) slot = i;
	if (slot < 0) slot = 0;
	snprintf(zooms[slot].app, sizeof zooms[slot].app, "%s", app);
	zooms[slot].zoom = z;
}

static const char *app_id(struct view *v) { return v->type == VIEW_XDG && v->xdg->app_id ? v->xdg->app_id : ""; }
static const char *title(struct view *v) { return v->type == VIEW_XDG && v->xdg->title ? v->xdg->title : ""; }

bool android_wants(struct view *v) { return v->type == VIEW_XDG && !strncmp(app_id(v), "waydroid.", 9); }

bool android_hidden(struct view *v) {
	if (v->type != VIEW_XDG) return false;
	const char *id = app_id(v);
	if (!strcmp(title(v), "InputMethod") && (!*id || !strncmp(id, "waydroid", 8) || !strcmp(id, "Waydroid"))) return true;
	return !strcmp(id, "Waydroid") && !v->server->android_desktop;
}

/* ------------------------------------------------------------------ finding the app on the Android screen */
// The box of a layer's solid pixels (alpha ≥ 200), in its own coordinates: measured when its size changes.
static struct wlr_box solid_box(struct android *a, struct wlr_surface *ss) {
	struct wlr_box whole = { 0, 0, ss->current.width, ss->current.height };
	struct solid *slot = NULL, *free_slot = NULL;
	for (int i = 0; i < 16; i++) {
		if (a->solid[i].surface == ss) { slot = &a->solid[i]; break; }
		if (!a->solid[i].surface && !free_slot) free_slot = &a->solid[i];
	}
	int64_t now = now_ms();
	if (slot && slot->w == whole.width && slot->h == whole.height) {
		if (slot->box.width > 0) return slot->box;
		if (now - slot->tried < 500) return whole;   // nothing solid last time: look again in a moment, not every frame
	}
	if (!slot) slot = free_slot ? free_slot : &a->solid[0];
	struct wlr_texture *tex = wlr_surface_get_texture(ss);
	if (!tex || !tex->width || !tex->height) return whole;
	int tw = tex->width, th = tex->height;
	uint32_t *px = malloc((size_t)tw * th * 4);
	if (!px) return whole;
	bool ok = wlr_texture_read_pixels(tex, &(struct wlr_texture_read_pixels_options){ .data = px, .format = DRM_FORMAT_ARGB8888, .stride = tw * 4 });
	int x1 = tw, y1 = th, x2 = -1, y2 = -1;
	if (ok) for (int y = 0; y < th; y++) for (int x = 0; x < tw; x++) {
		if ((px[y * tw + x] >> 24) < 200) continue;
		if (x < x1) x1 = x;
		if (x > x2) x2 = x;
		if (y < y1) y1 = y;
		if (y > y2) y2 = y;
	}
	free(px);
	*slot = (struct solid){ .surface = ss, .w = whole.width, .h = whole.height, .tried = now };
	if (!ok || x2 < x1) return whole;
	double kx = (double)whole.width / tw, ky = (double)whole.height / th;
	slot->box = (struct wlr_box){ (int)(x1 * kx), (int)(y1 * ky), (int)((x2 - x1 + 1) * kx), (int)((y2 - y1 + 1) * ky) };
	return slot->box;
}

static struct wlr_box shown_box(struct android *a) {
	struct view *v = a->v;
	struct wlr_box g = v->xdg->base->geometry;
	struct wlr_surface *srf = v->xdg->base->surface;
	int x1 = 0, y1 = 0, x2 = 0, y2 = 0;
	bool any = false;
	struct wlr_subsurface *sub;
	struct wl_list *lists[2] = { &srf->current.subsurfaces_above, &srf->current.subsurfaces_below };
	for (int i = 0; i < 2; i++) wl_list_for_each(sub, lists[i], current.link) {
		struct wlr_surface *ss = sub->surface;
		if (!ss->mapped || ss->current.width < 2 || ss->current.height < 2) continue;
		// a layer covering the whole Android screen is a background, not the app
		if (ss->current.width >= g.width && ss->current.height >= g.height) continue;
		struct wlr_box sb = solid_box(a, ss);
		int ax = sub->current.x + sb.x, ay = sub->current.y + sb.y, bx = ax + sb.width, by = ay + sb.height;
		if (!any) { x1 = ax; y1 = ay; x2 = bx; y2 = by; any = true; }
		else { if (ax < x1) x1 = ax; if (ay < y1) y1 = ay; if (bx > x2) x2 = bx; if (by > y2) y2 = by; }
	}
	a->has_content = any;
	if (!any) return g;
	struct wlr_box b = { .x = x1, .y = y1, .width = x2 - x1, .height = y2 - y1 };
	// Android's own caption bar: off
	int crop_top = v->server->android_crop_top;
	if (crop_top > 0 && b.height > crop_top * 3) { b.y += crop_top; b.height -= crop_top; }
	return b;
}

/* ------------------------------------------------------------------ size and zoom */
static struct wlr_box work_area(struct server *s) {
	struct output *o = primary_output(s);
	struct wlr_box b = { 0, 0, 1280, 800 };
	if (o) b = o->usable.width > 0 ? o->usable : b;
	extern struct wlr_box liquid_workarea;
	if (liquid_workarea.width > 0) b = liquid_workarea;
	return b;
}
// how much a w×h window can be scaled and still fit on the usable screen (with its title bar)
static double room_for(struct server *s, int w, int h) {
	struct wlr_box a = work_area(s);
	if (w <= 0 || h <= 0 || a.width <= 0 || a.height <= 0) return 1.0;
	double f = (double)(a.width - 2 * FIT_MARGIN) / w, g = (double)(a.height - FRAME_TITLE - 2 * FIT_MARGIN) / h;
	if (g < f) f = g;
	return f > 0.2 ? f : 0.2;
}
static double view_zoom(struct android *a) {
	double z = a->zoom > 0 ? a->zoom : 1.0;
	if (a->content.width > 0) { double f = room_for(a->v->server, a->content.width, a->content.height); if (z > f) z = f; }
	return z;
}
double android_zoom_of(struct view *v) { return v->android && v->android->applied > 0 ? v->android->applied : 1.0; }

void android_size(struct view *v, int *w, int *h) {
	struct android *a = v->android;
	if (!a || a->content.width <= 0) { *w = v->cw; *h = v->ch; return; }
	double z = view_zoom(a);
	*w = (int)(a->content.width * z + 0.5); *h = (int)(a->content.height * z + 0.5);
}

extern void view_client_size(struct view *v, int w, int h);

static void place(struct android *a) {
	struct wlr_box b = shown_box(a);
	if (a->content.width > 0) {
		// Android redraws its shadow while the pointer moves and windows change focus, passing through
		// in-between sizes: follow a new size only once it has held for a quarter of a second
		if (b.x != a->pending.x || b.y != a->pending.y || b.width != a->pending.width || b.height != a->pending.height) { a->pending = b; a->pending_since = now_ms(); }
		if (now_ms() - a->pending_since < 250) b = a->content;
	}
	if (b.width <= 0 || b.height <= 0) return;
	bool changed = b.x != a->content.x || b.y != a->content.y || b.width != a->content.width || b.height != a->content.height;
	a->content = b;
	double z = view_zoom(a);
	if (changed || z != a->applied) {
		a->applied = z;
		int w, h;
		android_size(a->v, &w, &h);
		view_client_size(a->v, w, h);
	}
}

/** The window manager resized the window: the app keeps its shape and is drawn bigger or smaller instead. */
void android_resize(struct view *v, int w, int h) {
	struct android *a = v->android;
	if (!a || a->content.width <= 0 || w <= 0) return;
	int cw, ch;
	android_size(v, &cw, &ch);
	if (cw == w && ch == h) return;
	// the window manager placing the new window, not you resizing it: back to the size it has
	if (now_ms() - a->created_ms < 2000) { v->cw = 0; view_client_size(v, cw, ch); return; }
	double z = (double)w / a->content.width;
	if (z < ZOOM_MIN) z = ZOOM_MIN;
	if (z > ZOOM_MAX) z = ZOOM_MAX;
	if (z > 0.97 && z < 1.03) z = 1.0;   // close to actual size: snap to it
	double f = room_for(v->server, a->content.width, a->content.height);
	if (z > f) z = f;
	a->zoom = z;
	android_set_zoom(v->server, app_id(v), z);
	if (wm_connected(v->server)) {
		char app[300]; json_str(app, sizeof app, app_id(v));
		ipc_send(v->server, "{\"ev\":\"zoom\",\"appId\":%s,\"zoom\":%.4f}", app, z);
	}
	a->applied = -1;
	place(a);
	android_size(v, &cw, &ch);
	if (cw != w || ch != h) { v->cw = 0; view_client_size(v, cw, ch); }
}

/* ------------------------------------------------------------------ drawing it */
struct lay { struct android *a; double z; };
static void lay_surface(struct wlr_surface *surface, int sx, int sy, void *data) {
	struct lay *L = data;
	struct android *a = L->a;
	struct abuf *ab = NULL;
	for (int i = 0; i < a->nbufs; i++) if (a->bufs[i].surface == surface) ab = &a->bufs[i];
	if (!ab) {
		if (a->nbufs >= 24) return;
		ab = &a->bufs[a->nbufs++];
		*ab = (struct abuf){ .surface = surface, .node = wlr_scene_buffer_create(a->v->content, NULL), .seq = 0 };
	}
	ab->seen = true;
	wlr_scene_node_raise_to_top(&ab->node->node);   // in the surfaces' own order (below, the screen, above)
	struct wlr_box b = a->content;
	int w = surface->current.width, h = surface->current.height;
	struct wlr_box sr = { sx, sy, w, h }, in;
	if (!surface->buffer || !wlr_box_intersection(&in, &sr, &b)) { wlr_scene_node_set_enabled(&ab->node->node, false); return; }
	if (ab->seq != surface->current.seq || !ab->node->buffer) {
		ab->seq = surface->current.seq;
		wlr_scene_buffer_set_buffer(ab->node, &surface->buffer->base);
	}
	double kx = (double)surface->buffer->base.width / w, ky = (double)surface->buffer->base.height / h;
	struct wlr_fbox src = { (in.x - sx) * kx, (in.y - sy) * ky, in.width * kx, in.height * ky };
	wlr_scene_buffer_set_source_box(ab->node, &src);
	int dw = (int)(in.width * L->z + 0.5), dh = (int)(in.height * L->z + 0.5);
	wlr_scene_buffer_set_dest_size(ab->node, dw > 0 ? dw : 1, dh > 0 ? dh : 1);
	wlr_scene_node_set_position(&ab->node->node, (int)((in.x - b.x) * L->z + 0.5), (int)((in.y - b.y) * L->z + 0.5));
	wlr_scene_node_set_enabled(&ab->node->node, true);
}

static void send_done(struct wlr_surface *surface, int sx, int sy, void *data) { wlr_surface_send_frame_done(surface, data); }

static void relayout(struct android *a) {
	for (int i = 0; i < a->nbufs; i++) a->bufs[i].seen = false;
	struct lay L = { a, a->applied > 0 ? a->applied : 1.0 };
	wlr_surface_for_each_surface(a->v->xdg->base->surface, lay_surface, &L);
	// layers that are gone
	for (int i = 0; i < a->nbufs;) {
		if (a->bufs[i].seen) { i++; continue; }
		wlr_scene_node_destroy(&a->bufs[i].node->node);
		a->bufs[i] = a->bufs[--a->nbufs];
	}
}

void android_commit(struct view *v) { if (v->android) { place(v->android); relayout(v->android); } }

extern void view_release(struct view *v);

/** Every ~16 ms: Android's layers need frame callbacks even where nothing shows, or it stops drawing. */
void android_frame(struct server *s) {
	struct timespec now;
	clock_gettime(CLOCK_MONOTONIC, &now);
	struct view *v;
	wl_list_for_each(v, &s->views, link) {
		if (v->type != VIEW_XDG || !v->mapped) continue;
		if (v->android) {
			struct android *a = v->android;
			place(a);
			relayout(a);
			// tell Android which screen it's on (it sizes its layers by that screen's scale)
			struct output *o = primary_output(s);
			if (o && a->entered != o->wlr) {
				if (a->entered) wlr_surface_send_leave(v->xdg->base->surface, a->entered);
				a->entered = o->wlr;
				wlr_surface_send_enter(v->xdg->base->surface, o->wlr);
			}
			wlr_xdg_surface_for_each_surface(v->xdg->base, send_done, &now);
		}
		// held back until it has something to show (and isn't one that stays hidden)
		if (v->held) view_release(v);
	}
}

void android_attach(struct view *v) {
	if (v->android) return;
	struct android *a = calloc(1, sizeof *a);
	a->v = v;
	a->zoom = zoom_for(app_id(v));
	a->created_ms = now_ms();
	v->android = a;
	// the app's own surfaces aren't drawn by the scene; ours, cropped and zoomed, are
	struct wlr_scene_node *n = v->xdg->base->data;
	if (n) wlr_scene_node_set_enabled(n, false);
	place(a);
	relayout(a);
}

void android_detach(struct view *v) {
	struct android *a = v->android;
	if (!a) return;
	for (int i = 0; i < a->nbufs; i++) wlr_scene_node_destroy(&a->bufs[i].node->node);
	struct wlr_scene_node *n = v->xdg->base->data;
	if (n) wlr_scene_node_set_enabled(n, true);
	// Android's desktop shown because it was asked for, now closed: hidden again from now on
	if (!strcmp(app_id(v), "Waydroid")) v->server->android_desktop = false;
	v->android = NULL;
	free(a);
}

bool android_has_content(struct view *v) { return !v->android || v->android->has_content; }

struct wlr_surface *android_surface_at(struct view *v, double vx, double vy, double *sx, double *sy) {
	struct android *a = v->android;
	if (!a || a->content.width <= 0) return NULL;
	double z = a->applied > 0 ? a->applied : 1.0;
	if (vx < 0 || vy < 0 || vx >= a->content.width * z || vy >= a->content.height * z) return NULL;
	double tx = a->content.x + vx / z, ty = a->content.y + vy / z;
	return wlr_surface_surface_at(v->xdg->base->surface, tx, ty, sx, sy);
}
