// Windows: Wayland (xdg-shell) and X11 (Xwayland) apps' windows, LiquidDesktop's own Electron windows, their
// popups, and what the window manager does with them (ipc.c): where they are, how big, stacked how, shown or not,
// focused, blurred, shadowed. A native app's title bar is a small Electron window of LiquidDesktop's, put inside
// the app's window (view_attach_frame) so the two always move, stack and hide together.
#include "liquid.h"
#include <signal.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <drm_fourcc.h>
#include <wlr/types/wlr_xdg_decoration_v1.h>
#include <wlr/types/wlr_subcompositor.h>
#include <wlr/types/wlr_ext_foreign_toplevel_list_v1.h>
#include <wlr/types/wlr_content_type_v1.h>
#ifdef HAVE_XWAYLAND
#include <xcb/xcb_icccm.h>
#endif

static const float SHADOW_COLOR[4] = { 0, 0, 0, 0.34f };
#define SHADOW_SIGMA 22
#define SHADOW_DY 14

const char *view_title(struct view *v) {
	const char *t = NULL;
	if (v->type == VIEW_XDG) t = v->xdg->title;
#ifdef HAVE_XWAYLAND
	else t = v->xsurface->title;
#endif
	return t ? t : "";
}
const char *view_app_id(struct view *v) {
	const char *a = NULL;
	if (v->type == VIEW_XDG) a = v->xdg->app_id;
#ifdef HAVE_XWAYLAND
	else a = v->xsurface->class;
#endif
	return a ? a : "";
}

struct view *view_by_id(struct server *s, uint32_t id) {
	struct view *v;
	wl_list_for_each(v, &s->views, link) if (v->id == id) return v;
	return NULL;
}

static struct wlr_scene_tree *role_tree(struct server *s, enum view_role r) {
	switch (r) {
	case ROLE_DESKTOP: return s->l_desktop;
	case ROLE_SHELL: return s->l_shell;
	case ROLE_OTHER: return s->l_unmanaged;
	default: return s->l_windows;
	}
}

static void update_enabled(struct view *v) {
	// (a new window stays out of sight until the window manager has said what it is and where it goes)
	bool on = v->mapped && v->visible && !v->held && v->role != ROLE_HIDDEN && v->role != ROLE_NEW && !android_hidden(v);
	if (v->role == ROLE_FRAME) on = v->mapped && v->frame_of && v->frame_of->mapped && v->frame_of->tb > 0;
	wlr_scene_node_set_enabled(&v->tree->node, on);
}

/* ------------------------------------------------------------------ effects: shadow, blur behind, rounded corners */
// Liquid Glass: how strongly a glass surface's rounded rim bends what's behind it (SceneFX, patched by
// subprojects/packagefiles/scenefx-liquid-glass.patch; a system SceneFX without it just blurs)
// (LIQUID_GLASS_REFRACTION scales it: 0 turns the rim off, 2 doubles it)
#define GLASS_REFRACTION 1.0f
#define WINDOW_REFRACTION 0.55f   // app windows: a quieter rim, they're large and full of their own detail
static void set_refraction(struct wlr_scene_blur *b, float r) {
#ifdef SCENEFX_HAS_REFRACTION
	static float scale = -1;
	if (scale < 0) { const char *e = getenv("LIQUID_GLASS_REFRACTION"); scale = e && *e ? (float)atof(e) : 1.0f; if (scale < 0) scale = 0; }
	wlr_scene_blur_set_refraction(b, r * scale);
#else
	(void)b; (void)r;
#endif
}

static void round_buffers(struct wlr_scene_buffer *b, int sx, int sy, void *data) {
	struct view *v = data;
	struct wlr_scene_surface *ss = wlr_scene_surface_try_from_buffer(b);
	if (!ss) return;
	int r = v->fx_radius;
	// only the window's own surface (not its sub-surfaces: video, a GL canvas) is rounded
	if (ss->surface != v->surface) { wlr_scene_buffer_set_corner_radius(b, 0); return; }
	if (v->role == ROLE_FRAME) wlr_scene_buffer_set_corner_radii(b, corner_radii_top(r));
	else if (v->frame && v->tb > 0) wlr_scene_buffer_set_corner_radii(b, corner_radii_bottom(r));
	else wlr_scene_buffer_set_corner_radius(b, r);
}

static void update_fx(struct view *v) {
	struct server *s = v->server;
	int w = v->w, h = v->h;
	if (v->role == ROLE_FRAME && v->frame_of) { v->fx_radius = v->frame_of->fx_radius; }
	wlr_scene_node_for_each_buffer(&v->content->node, round_buffers, v);
	bool shadow = v->fx_shadow && w > 0 && h > 0 && v->role == ROLE_WINDOW;
	wlr_scene_node_set_enabled(&v->shadow->node, shadow);
	if (shadow) {
		wlr_scene_shadow_set_size(v->shadow, w + SHADOW_SIGMA * 2, h + SHADOW_SIGMA * 2);
		wlr_scene_shadow_set_corner_radius(v->shadow, v->fx_radius + SHADOW_SIGMA / 2);
		wlr_scene_node_set_position(&v->shadow->node, -SHADOW_SIGMA, -SHADOW_SIGMA + SHADOW_DY);
		// (not under the window itself: see-through windows would show it through their glass)
		wlr_scene_shadow_set_clipped_region(v->shadow, (struct clipped_region){
			.area = { SHADOW_SIGMA, SHADOW_SIGMA - SHADOW_DY, w, h }, .corners = corner_radii_all(v->fx_radius) });
	}
	bool blur = v->fx_blur && !s->no_blur && w > 0 && h > 0;
	wlr_scene_node_set_enabled(&v->backblur->node, blur);
	if (blur) {
		wlr_scene_blur_set_size(v->backblur, w, h);
		wlr_scene_blur_set_corner_radius(v->backblur, v->fx_radius);
		set_refraction(v->backblur, s->window_glass && v->role == ROLE_WINDOW && v->fx_radius > 0 ? WINDOW_REFRACTION : 0);
	}
}

void view_set_fx(struct view *v, bool blur, int radius, bool shadow) {
	v->fx_blur = blur; v->fx_radius = radius < 0 ? 0 : radius; v->fx_shadow = shadow;
	update_fx(v);
	if (v->frame) update_fx(v->frame);
}

/** Settings › Appearance › refraction, for app windows: their blur's rim refracts too (or stops). */
void views_set_window_glass(struct server *s, bool on) {
	if (s->window_glass == on) return;
	s->window_glass = on;
	struct view *v;
	wl_list_for_each(v, &s->views, link) update_fx(v);
}

/** The shell's glass: a blur below each glass surface (x, y, w, h, corner radius, opacity, glass), in its own
 * coordinates. Glass (1) has the refracting rim; the rest (the menu bar, small round controls) is a plain blur. */
void view_set_blurs(struct view *v, struct blur_rect *r, int n) {
	if (v->server->no_blur) n = 0;
	if (n > MAX_RECTS) n = MAX_RECTS;
	for (int i = 0; i < n; i++) {
		if (!v->blur_nodes[i]) v->blur_nodes[i] = wlr_scene_blur_create(v->blurs, 1, 1);
		struct wlr_scene_blur *b = v->blur_nodes[i];
		wlr_scene_node_set_enabled(&b->node, r[i].w > 0 && r[i].h > 0 && r[i].o > 0.01f);
		wlr_scene_node_set_position(&b->node, r[i].x, r[i].y);
		wlr_scene_blur_set_size(b, r[i].w > 0 ? r[i].w : 1, r[i].h > 0 ? r[i].h : 1);
		wlr_scene_blur_set_corner_radius(b, r[i].r);
		// fading with its glass, instead of popping in at full strength
		float o = r[i].o > 1 ? 1 : r[i].o;
		wlr_scene_blur_set_alpha(b, o);
		wlr_scene_blur_set_strength(b, o);
		set_refraction(b, r[i].glass ? GLASS_REFRACTION : 0);
	}
	for (int i = n; i < MAX_RECTS; i++) if (v->blur_nodes[i]) wlr_scene_node_set_enabled(&v->blur_nodes[i]->node, false);
	v->nblur = n;
}

/* ------------------------------------------------------------------ geometry */
// (An app that draws its own shadow says where its window really starts inside its surface: its xdg geometry. The
// scene tree wlr_scene_xdg_surface_create made already shifts the surface by that much, so the window's corner is at
// the content's corner; shifting it again put Chromium's and GTK apps' windows a shadow's width up and left of their
// title bars, over them.)

void view_apply_geometry(struct view *v) {
	if (v->role == ROLE_FRAME) return;   // placed by the window it's in
	wlr_scene_node_set_position(&v->tree->node, v->x, v->y);
	wlr_scene_node_set_position(&v->content->node, 0, v->tb);
	int cw = v->w, ch = v->h - v->tb;
	if (cw < 1) cw = 1;
	if (ch < 1) ch = 1;
	if (v->android) android_resize(v, cw, ch);
	else if (v->type == VIEW_XDG) {
		if (v->xdg->base->initialized && (cw != v->sent_w || ch != v->sent_h)) {
			wlr_xdg_toplevel_set_size(v->xdg, cw, ch);
			v->sent_w = cw; v->sent_h = ch;
		}
	}
#ifdef HAVE_XWAYLAND
	else wlr_xwayland_surface_configure(v->xsurface, v->x, v->y + v->tb, cw, ch);
#endif
	if (v->frame) {
		struct view *f = v->frame;
		wlr_scene_node_set_position(&f->tree->node, 0, 0);
		f->w = v->w; f->h = v->tb; f->x = 0; f->y = 0;
		if (f->type == VIEW_XDG && f->xdg->base->initialized && v->tb > 0 && (f->sent_w != v->w || f->sent_h != v->tb)) {
			wlr_xdg_toplevel_set_size(f->xdg, v->w, v->tb);
			f->sent_w = v->w; f->sent_h = v->tb;
		}
		update_enabled(f);
		update_fx(f);
	}
	update_fx(v);
}

/* ------------------------------------------------------------------ roles, stacking, visibility */
/* ------------------------------------------------------------------ the window's name for screen sharing */
// Apps' windows are listed in ext-foreign-toplevel-list: that's how xdg-desktop-portal-wlr shares one window, and
// its identifier is what the window picker (main/session/screencast.js) hands back. The window manager hears it.
static void update_handle(struct view *v) {
	struct server *s = v->server;
	bool want = s->toplevels && v->mapped && !v->held && (v->role == ROLE_WINDOW || v->role == ROLE_NEW) && !v->frame_of;
	if (!want) {
		if (v->handle) { wlr_ext_foreign_toplevel_handle_v1_destroy(v->handle); v->handle = NULL; }
		return;
	}
	struct wlr_ext_foreign_toplevel_handle_v1_state st = { .title = view_title(v), .app_id = view_app_id(v) };
	if (v->handle) { wlr_ext_foreign_toplevel_handle_v1_update_state(v->handle, &st); return; }
	v->handle = wlr_ext_foreign_toplevel_handle_v1_create(s->toplevels, &st);
	if (v->handle && wm_connected(s) && v->announced) {
		char id[200]; json_str(id, sizeof id, v->handle->identifier);
		ipc_send(s, "{\"ev\":\"handle\",\"id\":%u,\"handle\":%s}", v->id, id);
	}
}

void view_set_role(struct view *v, enum view_role role) {
	if (v->role == role) return;
	if (v->role == ROLE_FRAME && v->frame_of) { v->frame_of->frame = NULL; v->frame_of = NULL; }
	v->role = role;
	if (role != ROLE_FRAME) wlr_scene_node_reparent(&v->tree->node, role_tree(v->server, role));
	// a desktop or shell layer: it isn't framed, rounded or shadowed
	if (role == ROLE_DESKTOP || role == ROLE_SHELL || role == ROLE_OTHER) { v->fx_shadow = false; v->fx_blur = false; v->fx_radius = 0; }
	update_enabled(v);
	update_fx(v);
	update_handle(v);
}

void view_attach_frame(struct view *f, struct view *to) {
	if (f->frame_of && f->frame_of != to) f->frame_of->frame = NULL;
	f->role = ROLE_FRAME;
	f->frame_of = to;
	update_handle(f);
	if (!to) { wlr_scene_node_reparent(&f->tree->node, f->server->l_windows); update_enabled(f); return; }
	if (to->frame && to->frame != f) { to->frame->frame_of = NULL; update_enabled(to->frame); }
	to->frame = f;
	wlr_scene_node_reparent(&f->tree->node, to->tree);
	wlr_scene_node_place_below(&f->tree->node, &to->content->node);
	view_apply_geometry(to);
	update_enabled(f);
}

void view_set_visible(struct view *v, bool on) {
	v->visible = on;
	update_enabled(v);
	if (v->frame) update_enabled(v->frame);
	pointer_refocus(v->server);
}

/** The windows layer, bottom → top (the window manager's stacking order). */
void view_stack(struct server *s, uint32_t *ids, int n) {
	for (int i = 0; i < n; i++) {
		struct view *v = view_by_id(s, ids[i]);
		if (!v || v->tree->node.parent != s->l_windows) continue;
		wlr_scene_node_raise_to_top(&v->tree->node);
#ifdef HAVE_XWAYLAND
		if (v->type == VIEW_X11 && v->mapped) wlr_xwayland_surface_restack(v->xsurface, NULL, XCB_STACK_MODE_ABOVE);
#endif
	}
	pointer_refocus(s);
}

static void set_activated(struct view *v, bool on) {
	if (!v) return;
	if (v->type == VIEW_XDG) { if (v->xdg->base->initialized) wlr_xdg_toplevel_set_activated(v->xdg, on); }
#ifdef HAVE_XWAYLAND
	else { wlr_xwayland_surface_activate(v->xsurface, on); if (on) wlr_xwayland_surface_restack(v->xsurface, NULL, XCB_STACK_MODE_ABOVE); }
#endif
}

void view_focus(struct server *s, struct view *v) {
	if (v && (!v->mapped || !v->surface)) v = NULL;
	// locked: only the lock screen (the shell) may have the keyboard, whoever asks
	if (s->locked && v && v->role != ROLE_SHELL) return;
	if (s->focused != v) { set_activated(s->focused, false); s->focused = v; }
	if (!v) { keyboard_focus_surface(s, NULL); return; }
	set_activated(v, true);
	keyboard_focus_surface(s, v->surface);
}

void view_close(struct view *v, bool kill_it) {
	if (kill_it) {
		struct wl_client *c = wl_resource_get_client(v->surface ? v->surface->resource : NULL);
#ifdef HAVE_XWAYLAND
		if (v->type == VIEW_X11) { if (v->xsurface->pid > 1) kill(v->xsurface->pid, SIGKILL); return; }
#endif
		if (c) wl_client_destroy(c);
		return;
	}
	if (v->type == VIEW_XDG) wlr_xdg_toplevel_send_close(v->xdg);
#ifdef HAVE_XWAYLAND
	else wlr_xwayland_surface_close(v->xsurface);
#endif
}

void view_set_states(struct view *v, bool activated, bool maximized, bool fullscreen, bool tiled) {
	(void)activated;
	if (v->type == VIEW_XDG) {
		if (!v->xdg->base->initialized) return;
		wlr_xdg_toplevel_set_maximized(v->xdg, maximized);
		wlr_xdg_toplevel_set_fullscreen(v->xdg, fullscreen);
		wlr_xdg_toplevel_set_tiled(v->xdg, tiled || maximized ? WLR_EDGE_TOP | WLR_EDGE_BOTTOM | WLR_EDGE_LEFT | WLR_EDGE_RIGHT : WLR_EDGE_NONE);
	}
#ifdef HAVE_XWAYLAND
	else { wlr_xwayland_surface_set_maximized(v->xsurface, maximized, maximized); wlr_xwayland_surface_set_fullscreen(v->xsurface, fullscreen); }
#endif
}

/* ------------------------------------------------------------------ telling the window manager */
static void hints_json(struct view *v, char *buf, size_t len) {
	int minw = 0, minh = 0, maxw = 0, maxh = 0; double aspect = 0;
	if (v->type == VIEW_XDG) {
		minw = v->xdg->current.min_width; minh = v->xdg->current.min_height;
		maxw = v->xdg->current.max_width; maxh = v->xdg->current.max_height;
	}
#ifdef HAVE_XWAYLAND
	else if (v->xsurface->size_hints) {
		xcb_size_hints_t *h = v->xsurface->size_hints;
		if (h->flags & XCB_ICCCM_SIZE_HINT_P_MIN_SIZE) { minw = h->min_width; minh = h->min_height; }
		else if (h->flags & XCB_ICCCM_SIZE_HINT_BASE_SIZE) { minw = h->base_width; minh = h->base_height; }
		if (h->flags & XCB_ICCCM_SIZE_HINT_P_MAX_SIZE) { maxw = h->max_width > 0 && h->max_width < 32768 ? h->max_width : 0; maxh = h->max_height > 0 && h->max_height < 32768 ? h->max_height : 0; }
		if ((h->flags & XCB_ICCCM_SIZE_HINT_P_ASPECT) && h->min_aspect_den && h->max_aspect_den && h->min_aspect_num * h->max_aspect_den == h->max_aspect_num * h->min_aspect_den)
			aspect = (double)h->min_aspect_num / h->min_aspect_den;
	}
#endif
	if (v->android) { int w, h; android_size(v, &w, &h); if (w > 0 && h > 0) aspect = (double)w / h; }
	snprintf(buf, len, "\"minW\":%d,\"minH\":%d,\"maxW\":%d,\"maxH\":%d,\"aspect\":%.5f", minw, minh, maxw, maxh, aspect);
}

static bool view_ssd(struct view *v) {
	if (v->type == VIEW_XDG) {
		// wanted (xdg-decoration / KDE server-decoration: main.c) or an Android window (its own caption is cropped off)
		return v->android || decoration_wants_frame(v->server, v->xdg);
	}
#ifdef HAVE_XWAYLAND
	return !(v->xsurface->decorations & WLR_XWAYLAND_SURFACE_DECORATIONS_NO_TITLE);
#else
	return false;
#endif
}

/** An xdg window's decoration changed (main.c): framed or not, the window manager adds or takes away the frame. */
void view_decoration_changed(struct view *v) {
	if (v->type != VIEW_XDG) return;   // (X11 windows: x_set_decorations)
	bool on = view_ssd(v);
	if (on == v->ssd) return;
	v->ssd = on;
	if (v->announced && wm_connected(v->server)) ipc_send(v->server, "{\"ev\":\"ssd\",\"id\":%u,\"on\":%s}", v->id, on ? "true" : "false");
}

static const char *x11_type(struct view *v) {
#ifdef HAVE_XWAYLAND
	static const struct { enum wlr_xwayland_net_wm_window_type t; const char *n; } types[] = {
		{ WLR_XWAYLAND_NET_WM_WINDOW_TYPE_DOCK, "dock" }, { WLR_XWAYLAND_NET_WM_WINDOW_TYPE_DESKTOP, "desktop" },
		{ WLR_XWAYLAND_NET_WM_WINDOW_TYPE_NOTIFICATION, "notification" }, { WLR_XWAYLAND_NET_WM_WINDOW_TYPE_SPLASH, "splash" },
		{ WLR_XWAYLAND_NET_WM_WINDOW_TYPE_TOOLTIP, "tooltip" }, { WLR_XWAYLAND_NET_WM_WINDOW_TYPE_MENU, "menu" },
		{ WLR_XWAYLAND_NET_WM_WINDOW_TYPE_DROPDOWN_MENU, "menu" }, { WLR_XWAYLAND_NET_WM_WINDOW_TYPE_POPUP_MENU, "menu" },
		{ WLR_XWAYLAND_NET_WM_WINDOW_TYPE_COMBO, "menu" }, { WLR_XWAYLAND_NET_WM_WINDOW_TYPE_DND, "dnd" },
		{ WLR_XWAYLAND_NET_WM_WINDOW_TYPE_DIALOG, "dialog" }, { WLR_XWAYLAND_NET_WM_WINDOW_TYPE_UTILITY, "utility" },
	};
	if (v->type == VIEW_X11) for (size_t i = 0; i < sizeof types / sizeof *types; i++) if (wlr_xwayland_surface_has_window_type(v->xsurface, types[i].t)) return types[i].n;
#else
	(void)v;
#endif
	return "normal";
}

static uint32_t parent_id(struct view *v) {
	struct view *o;
	if (v->type == VIEW_XDG && v->xdg->parent) { wl_list_for_each(o, &v->server->views, link) if (o->xdg == v->xdg->parent) return o->id; }
#ifdef HAVE_XWAYLAND
	if (v->type == VIEW_X11 && v->xsurface->parent) { wl_list_for_each(o, &v->server->views, link) if (o->type == VIEW_X11 && o->xsurface == v->xsurface->parent) return o->id; }
#endif
	return 0;
}

// a surface that says it's a game (the content-type protocol: SDL, Proton and gamescope set it)
static bool is_game(struct view *v) {
	return v->server->content_type && v->surface && wlr_surface_get_content_type_v1(v->server->content_type, v->surface) == WP_CONTENT_TYPE_V1_TYPE_GAME;
}

void view_announce(struct view *v) {
	struct server *s = v->server;
	if (!wm_connected(s)) return;
	char title[1024], app[400], hints[200];
	json_str(title, sizeof title, view_title(v));
	json_str(app, sizeof app, view_app_id(v));
	hints_json(v, hints, sizeof hints);
	char handle[200] = "null";
	if (v->handle) json_str(handle, sizeof handle, v->handle->identifier);
	pid_t pid = 0;
	int x = 0, y = 0, haspos = 0, xid = 0, fullscreen = 0, maximized = 0;
	if (v->type == VIEW_XDG) {
		struct wl_client *c = wl_resource_get_client(v->xdg->resource);
		wl_client_get_credentials(c, &pid, NULL, NULL);
		fullscreen = v->xdg->requested.fullscreen; maximized = v->xdg->requested.maximized;
	}
#ifdef HAVE_XWAYLAND
	else {
		struct wlr_xwayland_surface *xs = v->xsurface;
		pid = xs->pid; x = xs->x; y = xs->y; xid = xs->window_id;
		haspos = xs->size_hints && (xs->size_hints->flags & (XCB_ICCCM_SIZE_HINT_US_POSITION | XCB_ICCCM_SIZE_HINT_P_POSITION));
		fullscreen = xs->fullscreen; maximized = xs->maximized_horz && xs->maximized_vert;
	}
#endif
	char *inst = "";
#ifdef HAVE_XWAYLAND
	char ibuf[300];
	if (v->type == VIEW_X11) { json_str(ibuf, sizeof ibuf, v->xsurface->instance ? v->xsurface->instance : ""); inst = ibuf; }
#endif
	ipc_send(s, "{\"ev\":\"new\",\"id\":%u,\"type\":\"%s\",\"title\":%s,\"appId\":%s,\"instance\":%s,\"pid\":%d,\"parent\":%u,\"w\":%d,\"h\":%d,%s,"
		"\"ssd\":%s,\"wmType\":\"%s\",\"x\":%d,\"y\":%d,\"hasPos\":%s,\"xid\":%d,\"android\":%s,\"fullscreen\":%s,\"maximized\":%s,\"mapped\":%s,\"handle\":%s,\"game\":%s}",
		v->id, v->type == VIEW_XDG ? "xdg" : "x11", title, app, *inst ? inst : "\"\"", (int)pid, parent_id(v), v->cw, v->ch, hints,
		view_ssd(v) ? "true" : "false", x11_type(v), x, y, haspos ? "true" : "false", xid, v->android ? "true" : "false",
		fullscreen ? "true" : "false", maximized ? "true" : "false", v->mapped ? "true" : "false", handle, is_game(v) ? "true" : "false");
	v->announced = true;
	v->ssd = view_ssd(v);   // (what the window manager now knows: view_decoration_changed tells it about changes)
	appmenu_announce(v);
}

void views_send_all(struct server *s) {
	struct view *v;
	wl_list_for_each_reverse(v, &s->views, link) if (v->mapped && !v->held) view_announce(v);
}

static void send_title(struct view *v) {
	update_handle(v);
	if (!v->announced || !wm_connected(v->server)) return;
	char t[1024], a[400];
	json_str(t, sizeof t, view_title(v));
	json_str(a, sizeof a, view_app_id(v));
	ipc_send(v->server, "{\"ev\":\"title\",\"id\":%u,\"title\":%s,\"appId\":%s}", v->id, t, a);
}

static void send_request(struct view *v, const char *what, uint32_t edges) {
	if (!wm_connected(v->server)) {
		// nobody manages windows right now: grant what's harmless
		if (!strcmp(what, "activate")) view_focus(v->server, v);
		return;
	}
	char e[8] = "", *p = e;
	if (edges & WLR_EDGE_TOP) *p++ = 'n';
	if (edges & WLR_EDGE_BOTTOM) *p++ = 's';
	if (edges & WLR_EDGE_LEFT) *p++ = 'w';
	if (edges & WLR_EDGE_RIGHT) *p++ = 'e';
	*p = 0;
	ipc_send(v->server, "{\"ev\":\"request\",\"id\":%u,\"what\":\"%s\",\"edges\":\"%s\"}", v->id, what, e);
}

/* ------------------------------------------------------------------ common to both kinds */
static struct view *view_create(struct server *s, enum view_type type) {
	struct view *v = calloc(1, sizeof *v);
	v->server = s; v->type = type; v->id = s->next_id++;
	v->visible = true;
	v->fx_radius = 22; v->fx_shadow = true;
	v->tree = wlr_scene_tree_create(s->l_windows);
	v->tree->node.data = v;
	v->shadow = wlr_scene_shadow_create(v->tree, 1, 1, 22, SHADOW_SIGMA, SHADOW_COLOR);
	v->backblur = wlr_scene_blur_create(v->tree, 1, 1);
	v->blurs = wlr_scene_tree_create(v->tree);
	v->content = wlr_scene_tree_create(v->tree);
	wlr_scene_node_set_enabled(&v->shadow->node, false);
	wlr_scene_node_set_enabled(&v->backblur->node, false);
	wlr_scene_node_set_enabled(&v->tree->node, false);
	wl_list_insert(&s->views, &v->link);
	return v;
}

struct wlr_box liquid_workarea;   // the main monitor without menu bar and Dock (told by the window manager)

// shown for the first time: the window manager hears of it (or, with none, it goes in the middle and is focused)
static void view_show_first(struct view *v) {
	struct server *s = v->server;
	if (wm_connected(s)) view_announce(v);
	else if (s->greeter) {
		// the login screen: the whole main monitor (greeter.c)
		struct wlr_box b; greeter_box(s, &b);
		v->x = b.x; v->y = b.y; v->w = b.width; v->h = b.height; v->tb = 0;
		v->role = ROLE_WINDOW;
		v->fx_radius = 0; v->fx_shadow = false;   // (edge to edge: no window corners or shadow)
		view_apply_geometry(v);
	} else {
		struct output *o = primary_output(s);
		struct wlr_box b = { 0, 0, 1280, 800 };
		if (o) wlr_output_layout_get_box(s->layout, o->wlr, &b);
		v->w = v->cw > 0 ? v->cw : 800; v->h = v->ch > 0 ? v->ch : 600; v->tb = 0;
		v->x = b.x + (b.width - v->w) / 2; v->y = b.y + (b.height - v->h) / 3;
		if (v->x < b.x) v->x = b.x;
		if (v->y < b.y) v->y = b.y;
		v->role = ROLE_WINDOW;
		view_apply_geometry(v);
	}
	update_enabled(v);
	update_fx(v);
	update_handle(v);
	if (!wm_connected(s) && v->role != ROLE_SHELL && v->role != ROLE_DESKTOP) view_focus(s, v);
	pointer_refocus(s);
}

static bool should_hold(struct view *v) { return android_hidden(v) || (v->android && !android_has_content(v)); }

/** A held-back window that can be shown now (android.c checks every frame). */
void view_release(struct view *v) {
	if (!v->held || !v->mapped || should_hold(v)) return;
	v->held = false;
	if (v->android) android_size(v, &v->cw, &v->ch);
	if (!v->announced) view_show_first(v);
	else {
		if (wm_connected(v->server)) ipc_send(v->server, "{\"ev\":\"map\",\"id\":%u}", v->id);
		update_enabled(v);
	}
}

static void view_mapped(struct view *v, struct wlr_surface *surface) {
	struct server *s = v->server;
	v->mapped = true;
	v->surface = surface;
	if (android_wants(v)) android_attach(v);
	if (v->type == VIEW_XDG && !v->android) { v->cw = v->xdg->base->geometry.width; v->ch = v->xdg->base->geometry.height; }
#ifdef HAVE_XWAYLAND
	if (v->type == VIEW_X11) { v->cw = v->xsurface->width; v->ch = v->xsurface->height; }
#endif
	if (v->android) android_size(v, &v->cw, &v->ch);
	// Android: no window until the app has drawn into it (windows that open and close at once, Waydroid's start-up
	// placeholder, never reach the desktop); its keyboard window and (unless asked for) its desktop never do
	if (should_hold(v)) { v->held = true; update_enabled(v); return; }
	if (!v->announced) { view_show_first(v); return; }
	if (wm_connected(s)) ipc_send(s, "{\"ev\":\"map\",\"id\":%u}", v->id);
	update_enabled(v);
	if (v->frame) update_enabled(v->frame);
	update_fx(v);
	update_handle(v);
	pointer_refocus(s);
}

static void view_unmapped(struct view *v) {
	struct server *s = v->server;
	v->mapped = false;
	bool was_held = v->held;
	v->held = false;
	if (v->android) android_detach(v);
	update_enabled(v);
	if (v->frame) update_enabled(v->frame);
	if (s->focused == v) { s->focused = NULL; keyboard_focus_surface(s, NULL); }
	if (s->pointer_view == v) s->pointer_view = NULL;
	v->surface = NULL;
	update_handle(v);
	if (wm_connected(s) && v->announced && !was_held) ipc_send(s, "{\"ev\":\"unmap\",\"id\":%u}", v->id);
	pointer_refocus(s);
}

static void view_destroyed(struct view *v) {
	struct server *s = v->server;
	if (v->android) android_detach(v);
	if (v->frame) { v->frame->frame_of = NULL; wlr_scene_node_reparent(&v->frame->tree->node, s->l_windows); update_enabled(v->frame); }
	if (v->frame_of) v->frame_of->frame = NULL;
	if (s->focused == v) { s->focused = NULL; keyboard_focus_surface(s, NULL); }
	if (s->pointer_view == v) s->pointer_view = NULL;
	if (v->handle) { wlr_ext_foreign_toplevel_handle_v1_destroy(v->handle); v->handle = NULL; }
	if (wm_connected(s) && v->announced) ipc_send(s, "{\"ev\":\"destroy\",\"id\":%u}", v->id);
	wl_list_remove(&v->link);
	wlr_scene_node_destroy(&v->tree->node);
	free(v->last_title); free(v->last_app);
	free(v);
	pointer_refocus(s);
}

// the app chose its own size (or changed its size limits): the window manager hears about it
void view_client_size(struct view *v, int cw, int ch);
static void check_size(struct view *v, int cw, int ch) { view_client_size(v, cw, ch); }
void view_client_size(struct view *v, int cw, int ch) {
	if (cw <= 0 || ch <= 0) return;
	if (cw == v->cw && ch == v->ch) return;
	v->cw = cw; v->ch = ch;
	if (v->announced && wm_connected(v->server)) {
		char hints[200];
		hints_json(v, hints, sizeof hints);
		ipc_send(v->server, "{\"ev\":\"size\",\"id\":%u,\"w\":%d,\"h\":%d,%s}", v->id, cw, ch, hints);
	} else if (!wm_connected(v->server) && v->role == ROLE_WINDOW) { v->w = cw; v->h = ch + v->tb; view_apply_geometry(v); }
}

/* ------------------------------------------------------------------ xdg-shell windows */
static void xdg_map(struct wl_listener *l, void *data) { struct view *v = wl_container_of(l, v, map); view_mapped(v, v->xdg->base->surface); }
static void xdg_unmap(struct wl_listener *l, void *data) { struct view *v = wl_container_of(l, v, unmap); view_unmapped(v); }
static void xdg_commit(struct wl_listener *l, void *data) {
	struct view *v = wl_container_of(l, v, commit);
	struct wlr_xdg_surface *xs = v->xdg->base;
	if (xs->initial_commit) {
		// the app picks its own size first; the window manager decides once it has seen it
		wlr_xdg_toplevel_set_wm_capabilities(v->xdg, WLR_XDG_TOPLEVEL_WM_CAPABILITIES_MAXIMIZE | WLR_XDG_TOPLEVEL_WM_CAPABILITIES_FULLSCREEN | WLR_XDG_TOPLEVEL_WM_CAPABILITIES_MINIMIZE | WLR_XDG_TOPLEVEL_WM_CAPABILITIES_WINDOW_MENU);
		// the login screen (greeter.c): its very first size is the whole monitor, so its first frame already fills it
		if (v->server->greeter && !wm_connected(v->server)) {
			struct wlr_box b; greeter_box(v->server, &b);
			wlr_xdg_toplevel_set_fullscreen(v->xdg, true);
			wlr_xdg_toplevel_set_size(v->xdg, b.width, b.height); v->sent_w = b.width; v->sent_h = b.height;
			return;
		}
		if (v->w > 0 && v->h - v->tb > 0 && v->role != ROLE_NEW) { wlr_xdg_toplevel_set_size(v->xdg, v->w, v->h - v->tb); v->sent_w = v->w; v->sent_h = v->h - v->tb; }
		else wlr_xdg_toplevel_set_size(v->xdg, 0, 0);
		return;
	}
	if (!v->mapped) return;
	if (v->android) { android_commit(v); return; }
	check_size(v, xs->geometry.width, xs->geometry.height);
	if (v->server->greeter_waiting) greeter_commit(v, xs->geometry.width, xs->geometry.height);
	// a buffer swapped in for the main surface keeps its rounded corners
	if (v->fx_radius > 0 && v->role == ROLE_WINDOW) wlr_scene_node_for_each_buffer(&v->content->node, round_buffers, v);
	if (v->role == ROLE_FRAME) wlr_scene_node_for_each_buffer(&v->content->node, round_buffers, v);
	// min/max size changed
	static char key[64];
	snprintf(key, sizeof key, "%d,%d,%d,%d", v->xdg->current.min_width, v->xdg->current.min_height, v->xdg->current.max_width, v->xdg->current.max_height);
	if (!v->last_app || strcmp(v->last_app, key)) {
		bool first = !v->last_app;
		free(v->last_app); v->last_app = strdup(key);
		if (!first && v->announced && wm_connected(v->server)) {
			char hints[200]; hints_json(v, hints, sizeof hints);
			ipc_send(v->server, "{\"ev\":\"hints\",\"id\":%u,%s}", v->id, hints);
		}
	}
}
static void xdg_destroy(struct wl_listener *l, void *data) {
	struct view *v = wl_container_of(l, v, destroy);
	wl_list_remove(&v->map.link); wl_list_remove(&v->unmap.link); wl_list_remove(&v->commit.link); wl_list_remove(&v->destroy.link);
	wl_list_remove(&v->set_title.link); wl_list_remove(&v->set_app_id.link); wl_list_remove(&v->request_move.link); wl_list_remove(&v->request_resize.link);
	wl_list_remove(&v->request_maximize.link); wl_list_remove(&v->request_fullscreen.link); wl_list_remove(&v->request_minimize.link); wl_list_remove(&v->set_parent.link);
	view_destroyed(v);
}
static void xdg_set_title(struct wl_listener *l, void *data) {
	struct view *v = wl_container_of(l, v, set_title);
	if (v->android && android_hidden(v)) update_enabled(v);
	if (v->server->greeter_waiting) greeter_title(v);
	send_title(v);
}
static void xdg_set_app_id(struct wl_listener *l, void *data) {
	struct view *v = wl_container_of(l, v, set_app_id);
	if (v->mapped && !v->android && android_wants(v)) android_attach(v);
	send_title(v);
}
static void xdg_request_move(struct wl_listener *l, void *data) { struct view *v = wl_container_of(l, v, request_move); send_request(v, "move", 0); }
static void xdg_request_resize(struct wl_listener *l, void *data) {
	struct view *v = wl_container_of(l, v, request_resize);
	struct wlr_xdg_toplevel_resize_event *ev = data;
	send_request(v, "resize", ev->edges);
}
static void xdg_request_maximize(struct wl_listener *l, void *data) {
	struct view *v = wl_container_of(l, v, request_maximize);
	send_request(v, v->xdg->requested.maximized ? "maximize" : "unmaximize", 0);
	if (v->xdg->base->initialized) wlr_xdg_surface_schedule_configure(v->xdg->base);
}
static void xdg_request_fullscreen(struct wl_listener *l, void *data) {
	struct view *v = wl_container_of(l, v, request_fullscreen);
	send_request(v, v->xdg->requested.fullscreen ? "fullscreen" : "unfullscreen", 0);
	if (v->xdg->base->initialized) wlr_xdg_surface_schedule_configure(v->xdg->base);
}
static void xdg_request_minimize(struct wl_listener *l, void *data) { struct view *v = wl_container_of(l, v, request_minimize); send_request(v, "minimize", 0); }
static void xdg_set_parent(struct wl_listener *l, void *data) {
	struct view *v = wl_container_of(l, v, set_parent);
	if (v->announced && wm_connected(v->server)) ipc_send(v->server, "{\"ev\":\"parent\",\"id\":%u,\"parent\":%u}", v->id, parent_id(v));
}

static void new_xdg_toplevel(struct wl_listener *l, void *data) {
	struct server *s = wl_container_of(l, s, new_xdg_toplevel);
	struct wlr_xdg_toplevel *t = data;
	struct view *v = view_create(s, VIEW_XDG);
	v->xdg = t;
	struct wlr_scene_tree *st = wlr_scene_xdg_surface_create(v->content, t->base);
	t->base->data = st;
	v->map.notify = xdg_map; wl_signal_add(&t->base->surface->events.map, &v->map);
	v->unmap.notify = xdg_unmap; wl_signal_add(&t->base->surface->events.unmap, &v->unmap);
	v->commit.notify = xdg_commit; wl_signal_add(&t->base->surface->events.commit, &v->commit);
	v->destroy.notify = xdg_destroy; wl_signal_add(&t->events.destroy, &v->destroy);
	v->set_title.notify = xdg_set_title; wl_signal_add(&t->events.set_title, &v->set_title);
	v->set_app_id.notify = xdg_set_app_id; wl_signal_add(&t->events.set_app_id, &v->set_app_id);
	v->request_move.notify = xdg_request_move; wl_signal_add(&t->events.request_move, &v->request_move);
	v->request_resize.notify = xdg_request_resize; wl_signal_add(&t->events.request_resize, &v->request_resize);
	v->request_maximize.notify = xdg_request_maximize; wl_signal_add(&t->events.request_maximize, &v->request_maximize);
	v->request_fullscreen.notify = xdg_request_fullscreen; wl_signal_add(&t->events.request_fullscreen, &v->request_fullscreen);
	v->request_minimize.notify = xdg_request_minimize; wl_signal_add(&t->events.request_minimize, &v->request_minimize);
	v->set_parent.notify = xdg_set_parent; wl_signal_add(&t->events.set_parent, &v->set_parent);
}

/* ------------------------------------------------------------------ popups (menus, dropdowns, tooltips of Wayland apps) */
// All in one layer above everything (an app's menu must not end up under the menu bar), each placed where its
// parent surface is on screen, and kept on that monitor.
struct popup {
	struct wl_list link;
	struct server *server;
	struct wlr_xdg_popup *xdg;
	struct wlr_scene_tree *wrapper;   // at the parent surface's place on screen
	struct wlr_scene_tree *tree;      // the popup itself (wlroots puts it at its offset from the parent)
	struct wl_listener commit, destroy, reposition;
};
static struct wl_list popups;

static bool surface_screen_pos(struct server *s, struct wlr_surface *surface, int *x, int *y) {
	struct wlr_xdg_surface *xs = wlr_xdg_surface_try_from_wlr_surface(surface);
	if (xs && xs->data) {
		struct wlr_scene_tree *t = xs->data;
		if (wlr_scene_node_coords(&t->node, x, y)) {
			if (xs->role == WLR_XDG_SURFACE_ROLE_POPUP) { *x += 0; *y += 0; }
			return true;
		}
		// a popup's own tree sits at its offset inside the wrapper: coords include it
		return wlr_scene_node_coords(&t->node, x, y);
	}
	struct wlr_layer_surface_v1 *ls = wlr_layer_surface_v1_try_from_wlr_surface(surface);
	if (ls && ls->data) return wlr_scene_node_coords(&((struct wlr_scene_tree *)ls->data)->node, x, y);
	return false;
}

static void popup_place(struct popup *p) {
	struct server *s = p->server;
	if (!p->xdg->parent) return;
	int px = 0, py = 0;
	// the parent's surface origin on screen (a toplevel's tree is shifted by its geometry offset already)
	struct wlr_xdg_surface *parent = wlr_xdg_surface_try_from_wlr_surface(p->xdg->parent);
	if (parent && parent->data) {
		struct wlr_scene_tree *t = parent->data;
		bool on = false;
		// (a disabled window — minimized — still has coordinates; the popup simply follows them)
		wlr_scene_node_coords(&t->node, &px, &py);
		(void)on;
	} else surface_screen_pos(s, p->xdg->parent, &px, &py);
	if (parent && parent->role == WLR_XDG_SURFACE_ROLE_POPUP) {
		// a sub-menu: its parent popup's tree is inside its own wrapper; its coords are absolute already
	}
	wlr_scene_node_set_position(&p->wrapper->node, px, py);
	wlr_scene_node_raise_to_top(&p->wrapper->node);
}

static void popup_unconstrain(struct popup *p) {
	struct server *s = p->server;
	int px = 0, py = 0;
	struct wlr_xdg_surface *parent = p->xdg->parent ? wlr_xdg_surface_try_from_wlr_surface(p->xdg->parent) : NULL;
	if (parent && parent->data) wlr_scene_node_coords(&((struct wlr_scene_tree *)parent->data)->node, &px, &py);
	else if (p->xdg->parent) surface_screen_pos(s, p->xdg->parent, &px, &py);
	struct wlr_output *wo = wlr_output_layout_output_at(s->layout, px + p->xdg->scheduled.geometry.x, py + p->xdg->scheduled.geometry.y);
	if (!wo) { struct output *o = primary_output(s); wo = o ? o->wlr : NULL; }
	if (!wo) return;
	struct wlr_box b;
	wlr_output_layout_get_box(s->layout, wo, &b);
	// the box is in the parent surface's coordinates
	b.x -= px; b.y -= py;
	wlr_xdg_popup_unconstrain_from_box(p->xdg, &b);
}

static void popup_commit(struct wl_listener *l, void *data) {
	struct popup *p = wl_container_of(l, p, commit);
	if (p->xdg->base->initial_commit) { popup_unconstrain(p); wlr_xdg_surface_schedule_configure(p->xdg->base); }
	popup_place(p);
}
static void popup_reposition(struct wl_listener *l, void *data) { struct popup *p = wl_container_of(l, p, reposition); popup_unconstrain(p); }
static void popup_destroy(struct wl_listener *l, void *data) {
	struct popup *p = wl_container_of(l, p, destroy);
	wl_list_remove(&p->commit.link); wl_list_remove(&p->destroy.link); wl_list_remove(&p->reposition.link);
	wl_list_remove(&p->link);
	wlr_scene_node_destroy(&p->wrapper->node);
	free(p);
}
static void new_xdg_popup(struct wl_listener *l, void *data) {
	struct server *s = wl_container_of(l, s, new_xdg_popup);
	struct wlr_xdg_popup *xp = data;
	// a layer-shell panel's popups are made by the panel (main.c)
	if (xp->parent && wlr_layer_surface_v1_try_from_wlr_surface(xp->parent)) return;
	struct popup *p = calloc(1, sizeof *p);
	p->server = s; p->xdg = xp;
	p->wrapper = wlr_scene_tree_create(s->l_popups);
	p->tree = wlr_scene_xdg_surface_create(p->wrapper, xp->base);
	xp->base->data = p->tree;
	p->commit.notify = popup_commit; wl_signal_add(&xp->base->surface->events.commit, &p->commit);
	p->destroy.notify = popup_destroy; wl_signal_add(&xp->events.destroy, &p->destroy);
	p->reposition.notify = popup_reposition; wl_signal_add(&xp->events.reposition, &p->reposition);
	wl_list_insert(popups.prev, &p->link);
}

void popups_reposition(struct server *s) {
	struct popup *p;
	wl_list_for_each(p, &popups, link) popup_place(p);
}

/* ------------------------------------------------------------------ Xwayland windows */
#ifdef HAVE_XWAYLAND
static void x_map(struct wl_listener *l, void *data) {
	struct view *v = wl_container_of(l, v, map);
	if (!v->content->children.next || wl_list_empty(&v->content->children)) wlr_scene_subsurface_tree_create(v->content, v->xsurface->surface);
	view_mapped(v, v->xsurface->surface);
}
static void x_unmap(struct wl_listener *l, void *data) {
	struct view *v = wl_container_of(l, v, unmap);
	view_unmapped(v);
	struct wlr_scene_node *n, *tmp;
	wl_list_for_each_safe(n, tmp, &v->content->children, link) wlr_scene_node_destroy(n);
}
static void x_commit(struct wl_listener *l, void *data) {
	struct view *v = wl_container_of(l, v, commit);
	if (!v->mapped) return;
	check_size(v, v->xsurface->surface->current.width, v->xsurface->surface->current.height);
	if (v->fx_radius > 0) wlr_scene_node_for_each_buffer(&v->content->node, round_buffers, v);
}
static void x_associate(struct wl_listener *l, void *data) {
	struct view *v = wl_container_of(l, v, associate);
	v->map.notify = x_map; wl_signal_add(&v->xsurface->surface->events.map, &v->map);
	v->unmap.notify = x_unmap; wl_signal_add(&v->xsurface->surface->events.unmap, &v->unmap);
	v->commit.notify = x_commit; wl_signal_add(&v->xsurface->surface->events.commit, &v->commit);
}
static void x_dissociate(struct wl_listener *l, void *data) {
	struct view *v = wl_container_of(l, v, dissociate);
	wl_list_remove(&v->map.link); wl_list_remove(&v->unmap.link); wl_list_remove(&v->commit.link);
}
static void x_destroy(struct wl_listener *l, void *data) {
	struct view *v = wl_container_of(l, v, destroy);
	wl_list_remove(&v->associate.link); wl_list_remove(&v->dissociate.link); wl_list_remove(&v->destroy.link);
	wl_list_remove(&v->request_configure.link); wl_list_remove(&v->request_activate.link); wl_list_remove(&v->request_move.link);
	wl_list_remove(&v->request_resize.link); wl_list_remove(&v->request_maximize.link); wl_list_remove(&v->request_fullscreen.link);
	wl_list_remove(&v->request_minimize.link); wl_list_remove(&v->set_title.link); wl_list_remove(&v->set_class.link);
	wl_list_remove(&v->set_hints.link); wl_list_remove(&v->set_decorations.link);
	if (v->mapped) { wl_list_remove(&v->map.link); wl_list_remove(&v->unmap.link); wl_list_remove(&v->commit.link); }
	view_destroyed(v);
}
static void x_request_configure(struct wl_listener *l, void *data) {
	struct view *v = wl_container_of(l, v, request_configure);
	struct wlr_xwayland_surface_configure_event *ev = data;
	if (!v->mapped || !wm_connected(v->server) || !v->announced) {
		wlr_xwayland_surface_configure(v->xsurface, ev->x, ev->y, ev->width, ev->height);
		if (!wm_connected(v->server)) { v->x = ev->x; v->y = ev->y; }
		return;
	}
	ipc_send(v->server, "{\"ev\":\"configure\",\"id\":%u,\"x\":%d,\"y\":%d,\"w\":%d,\"h\":%d,\"mask\":%d}", v->id, ev->x, ev->y, ev->width, ev->height, ev->mask);
}
static void x_request_activate(struct wl_listener *l, void *data) { struct view *v = wl_container_of(l, v, request_activate); send_request(v, "activate", 0); }
static void x_request_move(struct wl_listener *l, void *data) { struct view *v = wl_container_of(l, v, request_move); send_request(v, "move", 0); }
static void x_request_resize(struct wl_listener *l, void *data) {
	struct view *v = wl_container_of(l, v, request_resize);
	struct wlr_xwayland_resize_event *ev = data;
	send_request(v, "resize", ev->edges);
}
static void x_request_maximize(struct wl_listener *l, void *data) {
	struct view *v = wl_container_of(l, v, request_maximize);
	send_request(v, v->xsurface->maximized_horz && v->xsurface->maximized_vert ? "maximize" : "unmaximize", 0);
}
static void x_request_fullscreen(struct wl_listener *l, void *data) {
	struct view *v = wl_container_of(l, v, request_fullscreen);
	send_request(v, v->xsurface->fullscreen ? "fullscreen" : "unfullscreen", 0);
}
static void x_request_minimize(struct wl_listener *l, void *data) {
	struct view *v = wl_container_of(l, v, request_minimize);
	struct wlr_xwayland_minimize_event *ev = data;
	if (ev->minimize) send_request(v, "minimize", 0); else send_request(v, "activate", 0);
}
static void x_set_title(struct wl_listener *l, void *data) { struct view *v = wl_container_of(l, v, set_title); send_title(v); }
static void x_set_class(struct wl_listener *l, void *data) { struct view *v = wl_container_of(l, v, set_class); send_title(v); }
static void x_set_hints(struct wl_listener *l, void *data) {
	struct view *v = wl_container_of(l, v, set_hints);
	if (!v->announced || !wm_connected(v->server)) return;
	char hints[200]; hints_json(v, hints, sizeof hints);
	ipc_send(v->server, "{\"ev\":\"hints\",\"id\":%u,%s}", v->id, hints);
}
static void x_set_decorations(struct wl_listener *l, void *data) {
	struct view *v = wl_container_of(l, v, set_decorations);
	if (v->announced && wm_connected(v->server)) ipc_send(v->server, "{\"ev\":\"ssd\",\"id\":%u,\"on\":%s}", v->id, view_ssd(v) ? "true" : "false");
}

/* X11 menus, tooltips and the like: shown exactly where they ask, above the windows */
static void um_map(struct wl_listener *l, void *data) {
	struct unmanaged *u = wl_container_of(l, u, map);
	u->tree = wlr_scene_subsurface_tree_create(u->server->l_unmanaged, u->xsurface->surface);
	wlr_scene_node_set_position(&u->tree->node, u->xsurface->x, u->xsurface->y);
	if (wlr_xwayland_surface_override_redirect_wants_focus(u->xsurface)) keyboard_focus_surface(u->server, u->xsurface->surface);
}
static void um_unmap(struct wl_listener *l, void *data) {
	struct unmanaged *u = wl_container_of(l, u, unmap);
	if (u->tree) wlr_scene_node_destroy(&u->tree->node);
	u->tree = NULL;
	if (u->server->focused_surface == u->xsurface->surface) view_focus(u->server, u->server->focused);
}
static void um_associate(struct wl_listener *l, void *data) {
	struct unmanaged *u = wl_container_of(l, u, associate);
	u->map.notify = um_map; wl_signal_add(&u->xsurface->surface->events.map, &u->map);
	u->unmap.notify = um_unmap; wl_signal_add(&u->xsurface->surface->events.unmap, &u->unmap);
}
static void um_dissociate(struct wl_listener *l, void *data) {
	struct unmanaged *u = wl_container_of(l, u, dissociate);
	wl_list_remove(&u->map.link); wl_list_remove(&u->unmap.link);
}
static void um_set_geometry(struct wl_listener *l, void *data) {
	struct unmanaged *u = wl_container_of(l, u, set_geometry);
	if (u->tree) wlr_scene_node_set_position(&u->tree->node, u->xsurface->x, u->xsurface->y);
}
static void um_request_configure(struct wl_listener *l, void *data) {
	struct unmanaged *u = wl_container_of(l, u, request_configure);
	struct wlr_xwayland_surface_configure_event *ev = data;
	wlr_xwayland_surface_configure(u->xsurface, ev->x, ev->y, ev->width, ev->height);
}
static void um_destroy(struct wl_listener *l, void *data) {
	struct unmanaged *u = wl_container_of(l, u, destroy);
	wl_list_remove(&u->associate.link); wl_list_remove(&u->dissociate.link); wl_list_remove(&u->destroy.link);
	wl_list_remove(&u->set_geometry.link); wl_list_remove(&u->request_configure.link);
	wl_list_remove(&u->link);
	free(u);
}

static void new_unmanaged(struct server *s, struct wlr_xwayland_surface *xs) {
	struct unmanaged *u = calloc(1, sizeof *u);
	u->server = s; u->xsurface = xs;
	u->associate.notify = um_associate; wl_signal_add(&xs->events.associate, &u->associate);
	u->dissociate.notify = um_dissociate; wl_signal_add(&xs->events.dissociate, &u->dissociate);
	u->destroy.notify = um_destroy; wl_signal_add(&xs->events.destroy, &u->destroy);
	u->set_geometry.notify = um_set_geometry; wl_signal_add(&xs->events.set_geometry, &u->set_geometry);
	u->request_configure.notify = um_request_configure; wl_signal_add(&xs->events.request_configure, &u->request_configure);
	wl_list_insert(&s->unmanaged, &u->link);
	if (xs->surface) um_associate(&u->associate, NULL);
}

void xwayland_new_surface(struct wl_listener *l, void *data) {
	struct server *s = wl_container_of(l, s, xwayland_new_surface);
	struct wlr_xwayland_surface *xs = data;
	if (xs->override_redirect) { new_unmanaged(s, xs); return; }
	struct view *v = view_create(s, VIEW_X11);
	v->xsurface = xs;
	xs->data = v;
	v->associate.notify = x_associate; wl_signal_add(&xs->events.associate, &v->associate);
	v->dissociate.notify = x_dissociate; wl_signal_add(&xs->events.dissociate, &v->dissociate);
	v->destroy.notify = x_destroy; wl_signal_add(&xs->events.destroy, &v->destroy);
	v->request_configure.notify = x_request_configure; wl_signal_add(&xs->events.request_configure, &v->request_configure);
	v->request_activate.notify = x_request_activate; wl_signal_add(&xs->events.request_activate, &v->request_activate);
	v->request_move.notify = x_request_move; wl_signal_add(&xs->events.request_move, &v->request_move);
	v->request_resize.notify = x_request_resize; wl_signal_add(&xs->events.request_resize, &v->request_resize);
	v->request_maximize.notify = x_request_maximize; wl_signal_add(&xs->events.request_maximize, &v->request_maximize);
	v->request_fullscreen.notify = x_request_fullscreen; wl_signal_add(&xs->events.request_fullscreen, &v->request_fullscreen);
	v->request_minimize.notify = x_request_minimize; wl_signal_add(&xs->events.request_minimize, &v->request_minimize);
	v->set_title.notify = x_set_title; wl_signal_add(&xs->events.set_title, &v->set_title);
	v->set_class.notify = x_set_class; wl_signal_add(&xs->events.set_class, &v->set_class);
	v->set_hints.notify = x_set_hints; wl_signal_add(&xs->events.set_size_hints, &v->set_hints);
	v->set_decorations.notify = x_set_decorations; wl_signal_add(&xs->events.set_decorations, &v->set_decorations);
	if (xs->surface) x_associate(&v->associate, NULL);
}
#endif

/* ------------------------------------------------------------------ what's under the pointer */
static bool in_rects(struct view *v, double x, double y) {
	if (v->input_full) return true;
	for (int i = 0; i < v->ninput; i++) {
		struct rect *r = &v->input[i];
		if (x >= r->x && y >= r->y && x < r->x + r->w && y < r->y + r->h) return true;
	}
	return false;
}

static struct wlr_surface *node_surface(struct wlr_scene_node *n) {
	if (!n || n->type != WLR_SCENE_NODE_BUFFER) return NULL;
	struct wlr_scene_surface *ss = wlr_scene_surface_try_from_buffer(wlr_scene_buffer_from_node(n));
	return ss ? ss->surface : NULL;
}

static struct view *hit_in_layer(struct wlr_scene_tree *layer, double lx, double ly, struct wlr_surface **surface, double *sx, double *sy) {
	struct wlr_scene_node *n;
	wl_list_for_each_reverse(n, &layer->children, link) {
		if (!n->enabled) continue;
		struct view *v = n->data;
		if (!v) continue;
		double vx = lx - v->x, vy = ly - v->y;
		if (v->role == ROLE_SHELL && !in_rects(v, vx, vy)) continue;
		if (v->android) {
			// (the title bar is a normal surface; the app's part is drawn zoomed and cropped)
			if (v->frame && vy < v->tb && vy >= 0 && vx >= 0 && vx < v->w) {
				struct wlr_scene_node *fn = wlr_scene_node_at(&v->frame->tree->node, lx, ly, sx, sy);
				struct wlr_surface *fs = node_surface(fn);
				if (fs) { *surface = fs; return v; }
			}
			struct wlr_surface *as = android_surface_at(v, vx, vy - v->tb, sx, sy);
			if (as) { *surface = as; return v; }
			continue;
		}
		// The title bar first, in its strip: it's stacked under the app (so the app's corners round over it), and an
		// app whose surface is larger than what it draws (Chromium's transparent shadow margin under X11, a client
		// that sized itself) would otherwise take the clicks meant for its traffic lights.
		if (v->frame && v->frame->tree->node.enabled && vy >= 0 && vy < v->tb && vx >= 0 && vx < v->w) {
			struct wlr_scene_node *fn = wlr_scene_node_at(&v->frame->tree->node, lx, ly, sx, sy);
			struct wlr_surface *fs = node_surface(fn);
			if (fs) { *surface = fs; return v; }
		}
		struct wlr_scene_node *hit = wlr_scene_node_at(n, lx, ly, sx, sy);
		struct wlr_surface *s = node_surface(hit);
		if (s) { *surface = s; return v; }
	}
	return NULL;
}

struct view *view_at(struct server *s, double lx, double ly, struct wlr_surface **surface, double *sx, double *sy) {
	*surface = NULL;
	struct wlr_scene_node *n;
	struct wlr_surface *srf;
	// popups first: they're on top of everything
	n = wlr_scene_node_at(&s->l_popups->node, lx, ly, sx, sy);
	if ((srf = node_surface(n))) { *surface = srf; return NULL; }
	if ((srf = layer_surface_at(s, lx, ly, sx, sy, true))) {
		// (overlay is above the shell, top below it: the shell is checked in between)
		struct wlr_scene_node *on = wlr_scene_node_at(&s->l_overlay->node, lx, ly, sx, sy);
		if (node_surface(on)) { *surface = srf; return NULL; }
	}
	struct view *v;
	if ((v = hit_in_layer(s->l_shell, lx, ly, surface, sx, sy))) return v;
	n = wlr_scene_node_at(&s->l_top->node, lx, ly, sx, sy);
	if ((srf = node_surface(n))) { *surface = srf; return NULL; }
	n = wlr_scene_node_at(&s->l_unmanaged->node, lx, ly, sx, sy);
	if ((srf = node_surface(n))) {
		// a view of role "other" is in this layer too
		for (struct wlr_scene_node *p = n; p; p = p->parent ? &p->parent->node : NULL) if (p->data) { *surface = srf; return p->data; }
		*surface = srf; return NULL;
	}
	if ((v = hit_in_layer(s->l_windows, lx, ly, surface, sx, sy))) return v;
	n = wlr_scene_node_at(&s->l_bottom->node, lx, ly, sx, sy);
	if ((srf = node_surface(n))) { *surface = srf; return NULL; }
	if ((v = hit_in_layer(s->l_desktop, lx, ly, surface, sx, sy))) return v;
	return NULL;
}

/* ------------------------------------------------------------------ a window's picture (Genie, Mission Control) */
struct cap { uint32_t *out; int W, H, ox, oy; };
static void cap_surface(struct wlr_surface *surface, int sx, int sy, void *data) {
	struct cap *c = data;
	struct wlr_texture *tex = wlr_surface_get_texture(surface);
	if (!tex || !surface->current.width || !surface->current.height) return;
	int tw = tex->width, th = tex->height, sw = surface->current.width, sh = surface->current.height;
	uint32_t *px = malloc((size_t)tw * th * 4);
	if (!px) return;
	if (!wlr_texture_read_pixels(tex, &(struct wlr_texture_read_pixels_options){ .data = px, .format = DRM_FORMAT_ARGB8888, .stride = tw * 4 })) { free(px); return; }
	int x0 = c->ox + sx, y0 = c->oy + sy;
	for (int y = 0; y < sh; y++) {
		int dy = y0 + y;
		if (dy < 0 || dy >= c->H) continue;
		int ty = y * th / sh;
		for (int x = 0; x < sw; x++) {
			int dx = x0 + x;
			if (dx < 0 || dx >= c->W) continue;
			uint32_t s = px[ty * tw + x * tw / sw], *d = &c->out[dy * c->W + dx];
			uint32_t a = s >> 24;
			if (a == 255 || !*d) { *d = s; continue; }
			if (!a) continue;
			// premultiplied "over"
			uint32_t r = 0;
			for (int sh2 = 0; sh2 < 32; sh2 += 8) {
				uint32_t sc = (s >> sh2) & 255, dc = (*d >> sh2) & 255;
				uint32_t v = sc + dc * (255 - a) / 255;
				r |= (v > 255 ? 255 : v) << sh2;
			}
			*d = r;
		}
	}
	free(px);
}
static void cap_view(struct view *v, struct cap *c, int ox, int oy) {
	c->ox = ox; c->oy = oy;
	if (v->type == VIEW_XDG) {
		struct wlr_box g = v->xdg->base->geometry;
		c->ox -= g.x; c->oy -= g.y;
		wlr_xdg_surface_for_each_surface(v->xdg->base, cap_surface, c);
	}
#ifdef HAVE_XWAYLAND
	else if (v->surface) wlr_surface_for_each_surface(v->surface, cap_surface, c);
#endif
}
/** Raw ARGB pixels of the whole window (with its title bar) into `path`. */
bool view_capture(struct view *v, const char *path, int *w, int *h) {
	int W = v->w > 0 ? v->w : v->cw, H = v->h > 0 ? v->h : v->ch;
	if (W <= 0 || H <= 0 || (size_t)W * H > 16000000 || !v->mapped) return false;
	uint32_t *out = calloc((size_t)W * H, 4);
	if (!out) return false;
	struct cap c = { out, W, H, 0, 0 };
	if (v->frame && v->tb > 0 && v->frame->mapped) cap_view(v->frame, &c, 0, 0);
	if (!v->android) cap_view(v, &c, 0, v->tb);
	FILE *f = fopen(path, "wb");
	bool ok = f && fwrite(out, 4, (size_t)W * H, f) == (size_t)W * H;
	if (f) fclose(f);
	free(out);
	*w = W; *h = H;
	return ok;
}

/* ------------------------------------------------------------------ set-up */
struct view *view_from_toplevel(struct server *s, struct wlr_xdg_toplevel *t) {
	struct view *v;
	wl_list_for_each(v, &s->views, link) if (v->type == VIEW_XDG && v->xdg == t) return v;
	return NULL;
}

void view_init(struct server *s) {
	wl_list_init(&popups);
	s->xdg_shell = wlr_xdg_shell_create(s->display, 6);
	s->new_xdg_toplevel.notify = new_xdg_toplevel;
	wl_signal_add(&s->xdg_shell->events.new_toplevel, &s->new_xdg_toplevel);
	s->new_xdg_popup.notify = new_xdg_popup;
	wl_signal_add(&s->xdg_shell->events.new_popup, &s->new_xdg_popup);
}

/* ------------------------------------------------------------------ the lock */
// Locked, the compositor itself keeps everything but the shell layer (where the lock screen is) out of sight, behind
// a black cover, and keeps the keyboard from the apps (view_focus). It stays that way until the window manager
// unlocks: if LiquidDesktop crashes or hangs on the lock screen, the desktop and the apps don't show through, and
// when it starts again it's told it was locked ("hello") and asks for the password again.
void view_set_locked(struct server *s, bool on) {
	s->locked = on;
	struct wlr_scene_tree *hide[] = { s->l_desktop, s->l_bottom, s->l_windows, s->l_unmanaged, s->l_top };
	for (size_t i = 0; i < sizeof hide / sizeof *hide; i++) wlr_scene_node_set_enabled(&hide[i]->node, !on);
	if (on) {
		struct wlr_box all; wlr_output_layout_get_box(s->layout, NULL, &all);
		static const float black[4] = { 0, 0, 0, 1 };
		if (!s->lock_cover) s->lock_cover = wlr_scene_rect_create(s->l_shell, 1, 1, black);
		wlr_scene_rect_set_size(s->lock_cover, all.width > 0 ? all.width : 1, all.height > 0 ? all.height : 1);
		wlr_scene_node_set_position(&s->lock_cover->node, all.x, all.y);
		wlr_scene_node_lower_to_bottom(&s->lock_cover->node);
		wlr_scene_node_set_enabled(&s->lock_cover->node, true);
		if (s->focused && s->focused->role != ROLE_SHELL) view_focus(s, NULL);
	} else if (s->lock_cover) wlr_scene_node_set_enabled(&s->lock_cover->node, false);
	pointer_refocus(s);
}
