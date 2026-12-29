// liquid-compositor: start-up, the Wayland protocols it offers, layer-shell panels, and the session it runs.
//
//   liquid-compositor [--no-blur] [--no-xwayland] [--debug] [--greeter] [-- command args…]
//   (--greeter: the login screen's compositor, in place of cage: greeter.c)
//
// The command (the LiquidDesktop session: session/liquid-desktop-session-inner) is started once everything is
// ready, with WAYLAND_DISPLAY, DISPLAY (Xwayland) and LIQUID_WM_SOCKET set; the compositor exits when it does.
// Run inside another desktop it opens a window of its own (wlroots' nested Wayland / X11 backends);
// WLR_BACKENDS=headless runs it with no screen at all (tools/wl-test.sh).
#include "liquid.h"
#include <getopt.h>
#include <signal.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/wait.h>
#include <time.h>
#include <unistd.h>
#include <wlr/types/wlr_alpha_modifier_v1.h>
#include <wlr/types/wlr_content_type_v1.h>
#include <wlr/types/wlr_cursor_shape_v1.h>
#include <wlr/types/wlr_data_control_v1.h>
#include <wlr/types/wlr_ext_data_control_v1.h>
#include <wlr/types/wlr_data_device.h>
#include <wlr/types/wlr_export_dmabuf_v1.h>
#include <wlr/types/wlr_ext_foreign_toplevel_list_v1.h>
#include <wlr/types/wlr_ext_image_capture_source_v1.h>
#include <wlr/types/wlr_ext_image_copy_capture_v1.h>
#include <wlr/types/wlr_fractional_scale_v1.h>
#include <wlr/types/wlr_gamma_control_v1.h>
#include <wlr/types/wlr_keyboard_shortcuts_inhibit_v1.h>
#include <wlr/types/wlr_linux_dmabuf_v1.h>
#include <wlr/types/wlr_output_power_management_v1.h>
#include <wlr/types/wlr_pointer_gestures_v1.h>
#include <wlr/types/wlr_tearing_control_v1.h>
#include <wlr/types/wlr_presentation_time.h>
#include <wlr/types/wlr_primary_selection.h>
#include <wlr/types/wlr_primary_selection_v1.h>
#include <wlr/types/wlr_screencopy_v1.h>
#include <wlr/types/wlr_server_decoration.h>
#include <wlr/types/wlr_single_pixel_buffer_v1.h>
#include <wlr/types/wlr_subcompositor.h>
#include <wlr/types/wlr_viewporter.h>
#include <wlr/types/wlr_virtual_keyboard_v1.h>
#include <wlr/types/wlr_virtual_pointer_v1.h>
#include <wlr/types/wlr_xdg_activation_v1.h>
#include <wlr/types/wlr_xdg_decoration_v1.h>
#include <wlr/types/wlr_xdg_output_v1.h>
#include <wlr/types/wlr_xdg_foreign_registry.h>
#include <wlr/types/wlr_xdg_foreign_v2.h>
#include <scenefx/render/fx_renderer/fx_renderer.h>

static struct server server;
static pid_t child = -1;

int64_t now_ms(void) { struct timespec t; clock_gettime(CLOCK_MONOTONIC, &t); return t.tv_sec * 1000LL + t.tv_nsec / 1000000; }

struct output *primary_output(struct server *s) {
	struct output *o, *first = NULL;
	wl_list_for_each(o, &s->outputs, link) { if (!o->wlr->enabled) continue; if (o->primary) return o; if (!first) first = o; }
	return first;
}

/* ------------------------------------------------------------------ layer-shell panels (other apps' bars, notifications) */
struct layer {
	struct wl_list link;
	struct server *server;
	struct wlr_layer_surface_v1 *wlr;
	struct wlr_scene_layer_surface_v1 *scene;
	struct wl_listener map, unmap, commit, destroy, new_popup;
	bool mapped;
};
static struct wl_list layers;

static struct wlr_scene_tree *layer_tree(struct server *s, enum zwlr_layer_shell_v1_layer l) {
	switch (l) {
	case ZWLR_LAYER_SHELL_V1_LAYER_BACKGROUND: case ZWLR_LAYER_SHELL_V1_LAYER_BOTTOM: return s->l_bottom;
	case ZWLR_LAYER_SHELL_V1_LAYER_TOP: return s->l_top;
	default: return s->l_overlay;
	}
}

void layer_arrange(struct server *s) {
	struct output *o;
	wl_list_for_each(o, &s->outputs, link) {
		struct wlr_box full;
		wlr_output_layout_get_box(s->layout, o->wlr, &full);
		struct wlr_box usable = full;
		struct layer *l;
		// exclusive zones first (bars), from the top layer down, like other compositors
		for (int pass = 3; pass >= 0; pass--) wl_list_for_each(l, &layers, link) {
			if (l->wlr->output != o->wlr || !l->wlr->initialized) continue;
			if ((int)l->wlr->current.layer != pass) continue;
			wlr_scene_layer_surface_v1_configure(l->scene, &full, &usable);
		}
		o->usable = usable;
	}
}

static void layer_map(struct wl_listener *li, void *data) {
	struct layer *l = wl_container_of(li, l, map);
	l->mapped = true;
	layer_arrange(l->server);
	// keyboard-interactive panels (a launcher like fuzzel) get the keys
	if (l->wlr->current.keyboard_interactive) keyboard_focus_surface(l->server, l->wlr->surface);
}
static void layer_unmap(struct wl_listener *li, void *data) {
	struct layer *l = wl_container_of(li, l, unmap);
	l->mapped = false;
	layer_arrange(l->server);
	if (l->server->focused_surface == l->wlr->surface) view_focus(l->server, l->server->focused);
}
static void layer_commit(struct wl_listener *li, void *data) {
	struct layer *l = wl_container_of(li, l, commit);
	struct wlr_scene_tree *want = layer_tree(l->server, l->wlr->current.layer);
	if (l->scene->tree->node.parent != want) wlr_scene_node_reparent(&l->scene->tree->node, want);
	if (l->wlr->initial_commit || l->wlr->current.committed) layer_arrange(l->server);
}
static void layer_destroy(struct wl_listener *li, void *data) {
	struct layer *l = wl_container_of(li, l, destroy);
	wl_list_remove(&l->link);
	wl_list_remove(&l->map.link); wl_list_remove(&l->unmap.link); wl_list_remove(&l->commit.link); wl_list_remove(&l->destroy.link);
	wl_list_remove(&l->new_popup.link);
	struct server *s = l->server;
	free(l);
	layer_arrange(s);
}
static void layer_new_popup(struct wl_listener *li, void *data) {
	struct layer *l = wl_container_of(li, l, new_popup);
	struct wlr_xdg_popup *p = data;
	// (the popup's scene tree hangs off the panel's own tree: it stays above the panel)
	struct wlr_scene_tree *t = wlr_scene_xdg_surface_create(l->scene->tree, p->base);
	p->base->data = t;
}
static void new_layer_surface(struct wl_listener *li, void *data) {
	struct server *s = wl_container_of(li, s, new_layer_surface);
	struct wlr_layer_surface_v1 *ls = data;
	if (!ls->output) { struct output *o = primary_output(s); if (!o) { wlr_layer_surface_v1_destroy(ls); return; } ls->output = o->wlr; }
	struct layer *l = calloc(1, sizeof *l);
	l->server = s; l->wlr = ls;
	l->scene = wlr_scene_layer_surface_v1_create(layer_tree(s, ls->pending.layer), ls);
	ls->data = l->scene->tree;
	l->map.notify = layer_map; wl_signal_add(&ls->surface->events.map, &l->map);
	l->unmap.notify = layer_unmap; wl_signal_add(&ls->surface->events.unmap, &l->unmap);
	l->commit.notify = layer_commit; wl_signal_add(&ls->surface->events.commit, &l->commit);
	l->destroy.notify = layer_destroy; wl_signal_add(&ls->events.destroy, &l->destroy);
	l->new_popup.notify = layer_new_popup; wl_signal_add(&ls->events.new_popup, &l->new_popup);
	wl_list_insert(&layers, &l->link);
}

/** The layer-shell surface at a point (top: the top/overlay layers, else background/bottom). */
struct wlr_surface *layer_surface_at(struct server *s, double lx, double ly, double *sx, double *sy, bool top) {
	struct wlr_scene_tree *trees[2] = { top ? s->l_overlay : s->l_bottom, top ? s->l_top : NULL };
	for (int i = 0; i < 2; i++) {
		if (!trees[i]) continue;
		struct wlr_scene_node *n = wlr_scene_node_at(&trees[i]->node, lx, ly, sx, sy);
		if (!n || n->type != WLR_SCENE_NODE_BUFFER) continue;
		struct wlr_scene_surface *ss = wlr_scene_surface_try_from_buffer(wlr_scene_buffer_from_node(n));
		if (ss) return ss->surface;
	}
	return NULL;
}

/* ------------------------------------------------------------------ decorations: who draws the title bar */
// Apps that can leave their title bar to the compositor (Qt/KDE, foot, Firefox…: they ask for it, or don't mind) get
// LiquidDesktop's own: the window manager frames them. Apps that ask to draw their own are left to: Electron's and
// Chromium's frameless windows (Discord, VS Code, Obsidian, Chromium without "Use system title bar"), GTK's
// headerbars, and every app that says nothing about it. Apps may change their minds (Chromium's setting, or dropping
// the decoration object): the window manager is told ("ssd") and adds or takes away the frame.
// Two protocols say it: xdg-decoration and KDE's older server-decoration (whose default is a title bar from us).
// X11 apps say it with Motif hints instead (view.c).
struct decoration {
	struct wl_list link;
	struct server *server;
	struct wlr_xdg_toplevel_decoration_v1 *wlr;
	struct wl_listener request_mode, commit, destroy;
};
struct kde_decoration {
	struct wl_list link;
	struct server *server;
	struct wlr_server_decoration *wlr;
	struct wl_listener mode, destroy;
};
static struct wl_list decorations, kde_decorations;
static struct wl_listener new_kde_decoration_l;
static struct server *kde_server;   // (the KDE manager's listener is ours, not the server's)

/** Does this window want LiquidDesktop's title bar? Asked whenever it matters, so it can't be out of date. */
bool decoration_wants_frame(struct server *s, struct wlr_xdg_toplevel *t) {
	(void)s;
	if (!t || !decorations.next) return false;
	struct decoration *d;
	// (no preference: ours, as before; only a window that asks to draw its own is left alone)
	wl_list_for_each(d, &decorations, link) if (d->wlr->toplevel == t) return d->wlr->requested_mode != WLR_XDG_TOPLEVEL_DECORATION_V1_MODE_CLIENT_SIDE;
	struct kde_decoration *k;
	wl_list_for_each(k, &kde_decorations, link) if (k->wlr->surface == t->base->surface) return k->wlr->mode == WLR_SERVER_DECORATION_MANAGER_MODE_SERVER;
	return false;
}

static struct view *view_of_surface(struct server *s, struct wlr_surface *surface) {
	struct view *v;
	wl_list_for_each(v, &s->views, link) if (v->type == VIEW_XDG && v->xdg && v->xdg->base->surface == surface) return v;
	return NULL;
}

// the answer the app gets: what it asked for (no preference: a title bar from us)
static void deco_apply(struct decoration *d) {
	if (!d->wlr->toplevel->base->initialized) return;
	wlr_xdg_toplevel_decoration_v1_set_mode(d->wlr, d->wlr->requested_mode == WLR_XDG_TOPLEVEL_DECORATION_V1_MODE_CLIENT_SIDE
		? WLR_XDG_TOPLEVEL_DECORATION_V1_MODE_CLIENT_SIDE : WLR_XDG_TOPLEVEL_DECORATION_V1_MODE_SERVER_SIDE);
}
static void deco_request_mode(struct wl_listener *l, void *data) {
	struct decoration *d = wl_container_of(l, d, request_mode);
	deco_apply(d);
	struct view *v = view_from_toplevel(d->server, d->wlr->toplevel);
	if (v) view_decoration_changed(v);
}
static void deco_commit(struct wl_listener *l, void *data) {
	struct decoration *d = wl_container_of(l, d, commit);
	if (d->wlr->toplevel->base->initial_commit) deco_apply(d);
}
static void deco_destroy(struct wl_listener *l, void *data) {
	struct decoration *d = wl_container_of(l, d, destroy);
	struct view *v = view_from_toplevel(d->server, d->wlr->toplevel);
	wl_list_remove(&d->request_mode.link); wl_list_remove(&d->commit.link); wl_list_remove(&d->destroy.link);
	wl_list_remove(&d->link);
	free(d);
	// it draws its own again (an unmapped window is going away with it: nothing to redo)
	if (v && v->mapped) view_decoration_changed(v);
}
static void new_decoration(struct wl_listener *l, void *data) {
	struct server *srv = wl_container_of(l, srv, new_decoration);
	struct wlr_xdg_toplevel_decoration_v1 *wd = data;
	struct decoration *d = calloc(1, sizeof *d);
	d->server = srv; d->wlr = wd;
	wl_list_insert(&decorations, &d->link);
	d->request_mode.notify = deco_request_mode; wl_signal_add(&wd->events.request_mode, &d->request_mode);
	d->commit.notify = deco_commit; wl_signal_add(&wd->toplevel->base->surface->events.commit, &d->commit);
	d->destroy.notify = deco_destroy; wl_signal_add(&wd->events.destroy, &d->destroy);
	deco_apply(d);
	// (no window yet: it asks decoration_wants_frame when it's made and announced)
	struct view *v = view_from_toplevel(srv, wd->toplevel);
	if (v) view_decoration_changed(v);
}

static void kde_deco_mode(struct wl_listener *l, void *data) {
	struct kde_decoration *k = wl_container_of(l, k, mode);
	struct view *v = view_of_surface(k->server, k->wlr->surface);
	if (v) view_decoration_changed(v);
}
static void kde_deco_destroy(struct wl_listener *l, void *data) {
	struct kde_decoration *k = wl_container_of(l, k, destroy);
	struct view *v = view_of_surface(k->server, k->wlr->surface);
	wl_list_remove(&k->mode.link); wl_list_remove(&k->destroy.link); wl_list_remove(&k->link);
	free(k);
	if (v && v->mapped) view_decoration_changed(v);
}
static void new_kde_decoration(struct wl_listener *l, void *data) {
	struct wlr_server_decoration *wd = data;
	struct kde_decoration *k = calloc(1, sizeof *k);
	k->server = kde_server;
	k->wlr = wd;
	wl_list_insert(&kde_decorations, &k->link);
	k->mode.notify = kde_deco_mode; wl_signal_add(&wd->events.mode, &k->mode);
	k->destroy.notify = kde_deco_destroy; wl_signal_add(&wd->events.destroy, &k->destroy);
	struct view *v = view_of_surface(k->server, wd->surface);
	if (v) view_decoration_changed(v);
}

/* ------------------------------------------------------------------ activation (an app asking to be brought forward) */
static void request_activate(struct wl_listener *l, void *data) {
	struct server *s = wl_container_of(l, s, request_activate);
	const struct wlr_xdg_activation_v1_request_activate_event *ev = data;
	struct wlr_xdg_toplevel *t = wlr_xdg_toplevel_try_from_wlr_surface(ev->surface);
	if (!t) return;
	struct view *v;
	wl_list_for_each(v, &s->views, link) if (v->xdg == t) {
		if (wm_connected(s)) ipc_send(s, "{\"ev\":\"request\",\"id\":%u,\"what\":\"activate\"}", v->id);
		else view_focus(s, v);
		return;
	}
}

/* ------------------------------------------------------------------ the periodic tick */
// ~60 times a second: Android's windows (which need frames even where nothing shows), popups that follow their
// window, and the screen-edge reveal of a hidden Dock / menu bar
static int on_tick(void *data) {
	struct server *s = data;
	android_frame(s);
	popups_reposition(s);
	wl_event_source_timer_update(s->tick, 16);
	return 0;
}

/* ------------------------------------------------------------------ Xwayland */
#ifdef HAVE_XWAYLAND
static void xwayland_ready(struct wl_listener *l, void *data) {
	struct server *s = wl_container_of(l, s, xwayland_ready);
	wlr_xwayland_set_seat(s->xwayland, s->seat);
	// X11 apps' own default pointer (over the root window and their windows without a cursor of their own)
	struct wlr_xcursor *xc = s->xcursor ? wlr_xcursor_manager_get_xcursor(s->xcursor, "default", 1) : NULL;
	if (xc) {
		struct wlr_xcursor_image *im = xc->images[0];
		wlr_xwayland_set_cursor(s->xwayland, wlr_xcursor_image_get_buffer(im), im->hotspot_x, im->hotspot_y);
	}
	update_workareas(s);
}
#endif

/** _NET_WORKAREA for X11 apps: each monitor without the menu bar / Dock (as told by the window manager). */
static struct wlr_box workareas[16];
static size_t nworkareas;
void update_workareas(struct server *s) {
#ifdef HAVE_XWAYLAND
	// (Xwayland starts the first time an X11 app needs it: until it's ready there's nowhere to put them, and
	// xwayland_ready sends them then)
	if (!s->xwayland || !s->xwayland->xwm || !nworkareas) return;
	wlr_xwayland_set_workareas(s->xwayland, workareas, nworkareas);
#else
	(void)s;
#endif
}
void set_workareas(struct server *s, struct wlr_box *boxes, int n) {
	nworkareas = n > 16 ? 16 : (n < 0 ? 0 : (size_t)n);
	memcpy(workareas, boxes, sizeof(struct wlr_box) * nworkareas);
	update_workareas(s);
}

/* ------------------------------------------------------------------ the session */
static void on_sigchld(int sig) { (void)sig; }
static int handle_signal(int sig, void *data) {
	if (sig == SIGCHLD) {
		int st;
		pid_t p;
		while ((p = waitpid(-1, &st, WNOHANG)) > 0) if (p == child) {
			wlr_log(WLR_INFO, "the session ended (%d): quitting", WIFEXITED(st) ? WEXITSTATUS(st) : -1);
			wl_display_terminate(server.display);
		}
		return 0;
	}
	wl_display_terminate(server.display);
	return 0;
}

static void start_child(char **argv) {
	child = fork();
	if (child == 0) {
		sigset_t set; sigemptyset(&set); sigprocmask(SIG_SETMASK, &set, NULL);
		setsid();
		execvp(argv[0], argv);
		fprintf(stderr, "liquid-compositor: could not start %s\n", argv[0]);
		_exit(127);
	}
}

int main(int argc, char **argv) {
	bool debug = false, xwayland = true;
	static const struct option opts[] = { { "no-blur", 0, 0, 'b' }, { "no-xwayland", 0, 0, 'x' }, { "debug", 0, 0, 'd' }, { "greeter", 0, 0, 'g' }, { "help", 0, 0, 'h' }, { "version", 0, 0, 'v' }, { 0 } };
	int c;
	while ((c = getopt_long(argc, argv, "+bxdghv", opts, NULL)) != -1) {
		switch (c) {
		case 'b': server.no_blur = true; break;
		case 'x': xwayland = false; break;
		case 'd': debug = true; break;
		case 'g': server.greeter = true; break;
		case 'v': printf("liquid-compositor 1.0\n"); return 0;   // install.sh checks that a build runs
		default: printf("usage: liquid-compositor [--no-blur] [--no-xwayland] [--debug] [--greeter] [-- command args…]\n"); return c == 'h' ? 0 : 1;
		}
	}
	if (getenv("LIQUID_SOFTWARE_RENDERING") && strcmp(getenv("LIQUID_SOFTWARE_RENDERING"), "1") == 0) server.no_blur = true;
	// tells everything the session starts whether windows get blurred behind (apps pick their translucency from it:
	// see-through only when there's a blur to see through to). Set here, where it's decided, before anything starts.
	if (server.no_blur) unsetenv("LIQUID_WINDOW_BLUR");
	else setenv("LIQUID_WINDOW_BLUR", "1", true);
	wlr_log_init(debug || getenv("LIQUID_WM_DEBUG") ? WLR_DEBUG : WLR_ERROR, NULL);
	struct server *s = &server;
	wl_list_init(&s->outputs); wl_list_init(&s->views); wl_list_init(&s->keyboards); wl_list_init(&s->unmanaged); wl_list_init(&layers); wl_list_init(&s->tools);
	s->next_id = 1;
	s->display = wl_display_create();
	s->loop = wl_display_get_event_loop(s->display);
	greeter_init(s);   // (before the monitors appear: they wait for the login screen's first frame)
	s->backend = wlr_backend_autocreate(s->loop, &s->session);
	if (!s->backend) { fprintf(stderr, "liquid-compositor: no backend (no screen, no seat?)\n"); return 1; }
	// SceneFX's renderer: GLES2, with blur, shadows and rounded corners
	s->renderer = fx_renderer_create(s->backend);
	if (!s->renderer) { fprintf(stderr, "liquid-compositor: no OpenGL ES renderer (it needs a GPU, or Mesa's llvmpipe)\n"); return 1; }
	wlr_renderer_init_wl_shm(s->renderer, s->display);
	if (wlr_renderer_get_texture_formats(s->renderer, WLR_BUFFER_CAP_DMABUF)) {
		struct wlr_linux_dmabuf_v1 *dmabuf = wlr_linux_dmabuf_v1_create_with_renderer(s->display, 5, s->renderer);
		s->scene = wlr_scene_create();
		if (dmabuf) wlr_scene_set_linux_dmabuf_v1(s->scene, dmabuf);
	} else s->scene = wlr_scene_create();
	s->allocator = wlr_allocator_autocreate(s->backend, s->renderer);
	if (!s->allocator) { fprintf(stderr, "liquid-compositor: no buffer allocator\n"); return 1; }

	s->compositor = wlr_compositor_create(s->display, 6, s->renderer);
	wlr_subcompositor_create(s->display);
	wlr_data_device_manager_create(s->display);
	wlr_primary_selection_v1_device_manager_create(s->display);
	wlr_data_control_manager_v1_create(s->display);           // clipboard managers (Clipboard History, wl-clipboard)
	wlr_ext_data_control_manager_v1_create(s->display, 1);
	wlr_viewporter_create(s->display);
	wlr_fractional_scale_manager_v1_create(s->display, 1);
	wlr_presentation_create(s->display, s->backend, 2);
	wlr_single_pixel_buffer_manager_v1_create(s->display);
	wlr_alpha_modifier_v1_create(s->display);
	s->content_type = wlr_content_type_manager_v1_create(s->display, 1);   // games say they are (Game Mode)
	s->tearing = wlr_tearing_control_manager_v1_create(s->display, 1);       // and may ask not to wait for vblank
	wlr_export_dmabuf_manager_v1_create(s->display);
	wlr_screencopy_manager_v1_create(s->display);              // screenshots and recordings (grim, wf-recorder, portals)
	wlr_ext_image_copy_capture_manager_v1_create(s->display, 1);
	wlr_ext_output_image_capture_source_manager_v1_create(s->display, 1);
	wlr_scene_set_gamma_control_manager_v1(s->scene, wlr_gamma_control_manager_v1_create(s->display));   // Night Shift tools
	wlr_output_power_manager_v1_create(s->display);
	wlr_keyboard_shortcuts_inhibit_v1_create(s->display);
	wlr_virtual_pointer_manager_v1_create(s->display);
	s->toplevels = wlr_ext_foreign_toplevel_list_v1_create(s->display, 1);   // windows to share (screen-sharing portal)
	struct wlr_xdg_foreign_registry *reg = wlr_xdg_foreign_registry_create(s->display);
	wlr_xdg_foreign_v2_create(s->display, reg);
	s->idle_notifier = wlr_idle_notifier_v1_create(s->display);
	s->idle_inhibit = wlr_idle_inhibit_v1_create(s->display);
	s->constraints = wlr_pointer_constraints_v1_create(s->display);   // games that capture the pointer
	s->relative = wlr_relative_pointer_manager_v1_create(s->display);
	struct wlr_xdg_activation_v1 *act = wlr_xdg_activation_v1_create(s->display);
	s->request_activate.notify = request_activate;
	wl_signal_add(&act->events.request_activate, &s->request_activate);
	wl_list_init(&decorations); wl_list_init(&kde_decorations);
	struct wlr_server_decoration_manager *sdm = wlr_server_decoration_manager_create(s->display);
	wlr_server_decoration_manager_set_default_mode(sdm, WLR_SERVER_DECORATION_MANAGER_MODE_SERVER);
	kde_server = s;
	new_kde_decoration_l.notify = new_kde_decoration;
	wl_signal_add(&sdm->events.new_decoration, &new_kde_decoration_l);
	struct wlr_xdg_decoration_manager_v1 *xdm = wlr_xdg_decoration_manager_v1_create(s->display);
	s->new_decoration.notify = new_decoration;
	wl_signal_add(&xdm->events.new_toplevel_decoration, &s->new_decoration);

	// the layers, bottom to top
	struct wlr_scene_tree *root = &s->scene->tree;
	s->l_desktop = wlr_scene_tree_create(root);
	s->l_bottom = wlr_scene_tree_create(root);
	s->l_windows = wlr_scene_tree_create(root);
	s->l_unmanaged = wlr_scene_tree_create(root);
	s->l_top = wlr_scene_tree_create(root);
	s->l_shell = wlr_scene_tree_create(root);
	s->l_overlay = wlr_scene_tree_create(root);
	s->l_popups = wlr_scene_tree_create(root);
	s->l_drag = wlr_scene_tree_create(root);
	s->l_veil = wlr_scene_tree_create(root);   // Night Shift on monitors without a gamma table
	// the frost of Liquid Glass: a strong blur, slightly brightened and saturated (like session/picom.conf had)
	wlr_scene_set_blur_data(s->scene, 3, 9, 0.02f, 0.96f, 0.92f, 1.35f);

	s->layer_shell = wlr_layer_shell_v1_create(s->display, 4);
	s->new_layer_surface.notify = new_layer_surface;
	wl_signal_add(&s->layer_shell->events.new_surface, &s->new_layer_surface);

	output_init(s);
	wlr_xdg_output_manager_v1_create(s->display, s->layout);
	view_init(s);
	input_init(s);
	gestures_init(s);
	appmenu_init(s);

#ifdef HAVE_XWAYLAND
	if (xwayland && !getenv("LIQUID_NO_XWAYLAND")) {
		s->xwayland = wlr_xwayland_create(s->display, s->compositor, true);
		if (s->xwayland) {
			s->xwayland_ready.notify = xwayland_ready;
			wl_signal_add(&s->xwayland->events.ready, &s->xwayland_ready);
			extern void xwayland_new_surface(struct wl_listener *l, void *data);
			s->xwayland_new_surface.notify = xwayland_new_surface;
			wl_signal_add(&s->xwayland->events.new_surface, &s->xwayland_new_surface);
			setenv("DISPLAY", s->xwayland->display_name, true);
		} else wlr_log(WLR_ERROR, "Xwayland could not start: X11 apps won't open");
	} else unsetenv("DISPLAY");
#else
	(void)xwayland;
	unsetenv("DISPLAY");
#endif

	const char *sock = wl_display_add_socket_auto(s->display);
	if (!sock) { fprintf(stderr, "liquid-compositor: no Wayland socket\n"); return 1; }
	if (!wlr_backend_start(s->backend)) { fprintf(stderr, "liquid-compositor: the backend did not start\n"); return 1; }
	setenv("WAYLAND_DISPLAY", sock, true);
	ipc_init(s);
	printf("WAYLAND_DISPLAY=%s\n", sock);
	if (getenv("DISPLAY")) printf("DISPLAY=%s\n", getenv("DISPLAY"));   // (tools/wl-test.sh starts X11 apps there)
	fflush(stdout);

	s->tick = wl_event_loop_add_timer(s->loop, on_tick, s);
	wl_event_source_timer_update(s->tick, 16);
	signal(SIGCHLD, on_sigchld);
	wl_event_loop_add_signal(s->loop, SIGCHLD, handle_signal, NULL);
	wl_event_loop_add_signal(s->loop, SIGTERM, handle_signal, NULL);
	wl_event_loop_add_signal(s->loop, SIGINT, handle_signal, NULL);
	signal(SIGPIPE, SIG_IGN);
	if (optind < argc) start_child(argv + optind);

	wl_display_run(s->display);

	if (child > 0) kill(-child, SIGTERM);
	if (s->socket_path) unlink(s->socket_path);
	if (s->tool_path) unlink(s->tool_path);
	// wlroots 0.20 asserts that every listener is gone before its objects are destroyed; the process is ending, so
	// disconnecting the clients (they see the compositor go away cleanly) and the backend (outputs released) is enough.
	wl_display_destroy_clients(s->display);
	wl_list_remove(&s->new_input.link);
	wl_list_remove(&s->new_output.link);
	wlr_backend_destroy(s->backend);
	return 0;
}
