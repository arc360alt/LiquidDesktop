// Global menus for native Wayland apps: where a window's menu bar is published on D-Bus, so LiquidDesktop can show
// it in its own menu bar (main/session/appmenu.js reads and drives the menus; this only learns their addresses).
// Two ways apps tell a compositor:
//   • KDE's appmenu interface (Qt and KDE apps): a com.canonical.dbusmenu service + object path per surface
//   • GTK's gtk_shell1 (GtkApplication windows): the app's bus name and the paths of its menu bar (org.gtk.Menus)
//     and actions (org.gtk.Actions). Told that the desktop shows menu bars (the global_menu_bar capability), GTK
//     hides the window's own.
// X11 apps don't come here: they register with the AppMenu registrar (main/session/appmenu.js) by window id.
// The window manager gets {"ev":"appmenu","id":…,"kind":"dbusmenu"|"gtk"|null,…} once the window is announced, and
// again whenever it changes. "globalmenu 0|1" (Settings › Menu Bar) says whether to offer it at all.
#include "liquid.h"
#include "kde-appmenu-protocol.h"
#include "gtk-shell-protocol.h"
#include <stdlib.h>
#include <string.h>

struct menu_info {
	struct wl_list link;          // menus
	struct server *server;
	struct wl_resource *resource; // the org_kde_kwin_appmenu or gtk_surface1
	struct wlr_surface *surface;
	struct wl_listener surface_destroy;
	bool gtk;
	char *service, *path;         // KDE: the dbusmenu
	char *bus, *menubar, *actions_win, *actions_app;   // GTK
};

static struct wl_list menus;
static struct wl_list gtk_shells;   // bound gtk_shell1 resources, told when the capability changes
static bool offered = true;

static void set_str(char **dst, const char *src) { free(*dst); *dst = src && *src ? strdup(src) : NULL; }

static struct view *view_of(struct server *s, struct wlr_surface *surface) {
	if (!surface) return NULL;
	struct view *v;
	wl_list_for_each(v, &s->views, link) if (v->type == VIEW_XDG && v->xdg && v->xdg->base->surface == surface) return v;
	return NULL;
}

static bool has_menu(struct menu_info *m) { return m->gtk ? (m->bus && m->menubar) : (m->service && m->path); }

static void send_info(struct server *s, struct view *v, struct menu_info *m) {
	if (!wm_connected(s) || !v || !v->announced) return;
	if (!m || !has_menu(m)) { ipc_send(s, "{\"ev\":\"appmenu\",\"id\":%u,\"kind\":null}", v->id); return; }
	char a[600], b[600], c[600], d[600];
	if (!m->gtk) {
		json_str(a, sizeof a, m->service); json_str(b, sizeof b, m->path);
		ipc_send(s, "{\"ev\":\"appmenu\",\"id\":%u,\"kind\":\"dbusmenu\",\"service\":%s,\"path\":%s}", v->id, a, b);
	} else {
		json_str(a, sizeof a, m->bus); json_str(b, sizeof b, m->menubar);
		json_str(c, sizeof c, m->actions_win); json_str(d, sizeof d, m->actions_app);
		ipc_send(s, "{\"ev\":\"appmenu\",\"id\":%u,\"kind\":\"gtk\",\"bus\":%s,\"menubar\":%s,\"win\":%s,\"app\":%s}", v->id, a, b,
			m->actions_win ? c : "null", m->actions_app ? d : "null");
	}
}

static void changed(struct menu_info *m) { send_info(m->server, view_of(m->server, m->surface), m); }

/** A window was just announced to the window manager: its menu, if it already said where that is. */
void appmenu_announce(struct view *v) {
	if (v->type != VIEW_XDG || !v->xdg || !menus.next) return;
	struct menu_info *m;
	wl_list_for_each(m, &menus, link) if (m->surface == v->xdg->base->surface && has_menu(m)) { send_info(v->server, v, m); return; }
}

static void info_free(struct menu_info *m) {
	struct view *v = view_of(m->server, m->surface);
	bool had = has_menu(m);
	wl_list_remove(&m->link);
	wl_list_remove(&m->surface_destroy.link);
	free(m->service); free(m->path); free(m->bus); free(m->menubar); free(m->actions_win); free(m->actions_app);
	if (m->resource) wl_resource_set_user_data(m->resource, NULL);
	struct server *s = m->server;
	free(m);
	if (had) send_info(s, v, NULL);
}

static void on_surface_destroy(struct wl_listener *l, void *data) {
	struct menu_info *m = wl_container_of(l, m, surface_destroy);
	m->surface = NULL;   // (the window is going too: nothing to tell)
	wl_list_remove(&m->surface_destroy.link);
	wl_list_init(&m->surface_destroy.link);
}

static void on_resource_destroy(struct wl_resource *r) {
	struct menu_info *m = wl_resource_get_user_data(r);
	if (m) { m->resource = NULL; info_free(m); }
}

static struct menu_info *info_new(struct server *s, struct wl_resource *r, struct wlr_surface *surface, bool gtk) {
	struct menu_info *m = calloc(1, sizeof *m);
	if (!m) return NULL;
	m->server = s; m->resource = r; m->surface = surface; m->gtk = gtk;
	m->surface_destroy.notify = on_surface_destroy;
	wl_signal_add(&surface->events.destroy, &m->surface_destroy);
	wl_list_insert(&menus, &m->link);
	return m;
}

static void destroy_request(struct wl_client *c, struct wl_resource *r) { wl_resource_destroy(r); }

/* ------------------------------------------------------------------ KDE's appmenu */
static void kde_set_address(struct wl_client *c, struct wl_resource *r, const char *service, const char *path) {
	struct menu_info *m = wl_resource_get_user_data(r);
	if (!m) return;
	set_str(&m->service, service); set_str(&m->path, path);
	changed(m);
}
static const struct org_kde_kwin_appmenu_interface kde_menu_impl = { .set_address = kde_set_address, .release = destroy_request };

static void kde_create(struct wl_client *c, struct wl_resource *mgr, uint32_t id, struct wl_resource *surface_res) {
	struct server *s = wl_resource_get_user_data(mgr);
	struct wl_resource *r = wl_resource_create(c, &org_kde_kwin_appmenu_interface, wl_resource_get_version(mgr), id);
	if (!r) { wl_client_post_no_memory(c); return; }
	struct menu_info *m = info_new(s, r, wlr_surface_from_resource(surface_res), false);
	wl_resource_set_implementation(r, &kde_menu_impl, m, on_resource_destroy);
}
static const struct org_kde_kwin_appmenu_manager_interface kde_mgr_impl = { .create = kde_create, .release = destroy_request };

static void kde_bind(struct wl_client *c, void *data, uint32_t version, uint32_t id) {
	struct wl_resource *r = wl_resource_create(c, &org_kde_kwin_appmenu_manager_interface, version, id);
	if (!r) { wl_client_post_no_memory(c); return; }
	wl_resource_set_implementation(r, &kde_mgr_impl, data, NULL);
}

/* ------------------------------------------------------------------ GTK's gtk_shell1 */
static void gtk_set_dbus_properties(struct wl_client *c, struct wl_resource *r, const char *app_id, const char *app_menu_path,
		const char *menubar_path, const char *window_path, const char *application_path, const char *bus_name) {
	struct menu_info *m = wl_resource_get_user_data(r);
	if (!m) return;
	set_str(&m->bus, bus_name); set_str(&m->menubar, menubar_path);
	set_str(&m->actions_win, window_path); set_str(&m->actions_app, application_path);
	changed(m);
}
static void gtk_noop(struct wl_client *c, struct wl_resource *r) {}
// gtk_window_present() without xdg-activation: brought forward, as the window manager decides
static void gtk_present_view(struct wl_resource *r) {
	struct menu_info *m = wl_resource_get_user_data(r);
	struct view *v = m ? view_of(m->server, m->surface) : NULL;
	if (v && wm_connected(v->server)) ipc_send(v->server, "{\"ev\":\"request\",\"id\":%u,\"what\":\"activate\"}", v->id);
}
static void gtk_present(struct wl_client *c, struct wl_resource *r, uint32_t time) { gtk_present_view(r); }
static void gtk_request_focus(struct wl_client *c, struct wl_resource *r, const char *startup_id) { gtk_present_view(r); }
static const struct gtk_surface1_interface gtk_surface_impl = {
	.set_dbus_properties = gtk_set_dbus_properties, .set_modal = gtk_noop, .unset_modal = gtk_noop,
	.present = gtk_present, .request_focus = gtk_request_focus, .release = destroy_request,
};

static void gtk_get_surface(struct wl_client *c, struct wl_resource *shell, uint32_t id, struct wl_resource *surface_res) {
	struct server *s = wl_resource_get_user_data(shell);
	struct wl_resource *r = wl_resource_create(c, &gtk_surface1_interface, wl_resource_get_version(shell), id);
	if (!r) { wl_client_post_no_memory(c); return; }
	struct menu_info *m = info_new(s, r, wlr_surface_from_resource(surface_res), true);
	wl_resource_set_implementation(r, &gtk_surface_impl, m, on_resource_destroy);
}
static void gtk_set_startup_id(struct wl_client *c, struct wl_resource *r, const char *id) {}
static void gtk_system_bell(struct wl_client *c, struct wl_resource *r, struct wl_resource *surface) {}
static void gtk_notify_launch(struct wl_client *c, struct wl_resource *r, const char *id) {}
static const struct gtk_shell1_interface gtk_shell_impl = {
	.get_gtk_surface = gtk_get_surface, .set_startup_id = gtk_set_startup_id,
	.system_bell = gtk_system_bell, .notify_launch = gtk_notify_launch,
};

static uint32_t capabilities(void) { return offered ? GTK_SHELL1_CAPABILITY_GLOBAL_MENU_BAR : 0; }
static void gtk_shell_gone(struct wl_resource *r) { wl_list_remove(wl_resource_get_link(r)); }
static void gtk_bind(struct wl_client *c, void *data, uint32_t version, uint32_t id) {
	struct wl_resource *r = wl_resource_create(c, &gtk_shell1_interface, version, id);
	if (!r) { wl_client_post_no_memory(c); return; }
	wl_resource_set_implementation(r, &gtk_shell_impl, data, gtk_shell_gone);
	wl_list_insert(&gtk_shells, wl_resource_get_link(r));
	gtk_shell1_send_capabilities(r, capabilities());
}

/** Settings › Menu Bar › apps' menus in the menu bar: GTK apps are told whether to keep theirs in the window. */
void appmenu_offer(struct server *s, bool on) {
	if (offered == on) return;
	offered = on;
	struct wl_resource *r;
	wl_resource_for_each(r, &gtk_shells) gtk_shell1_send_capabilities(r, capabilities());
}

void appmenu_init(struct server *s) {
	wl_list_init(&menus);
	wl_list_init(&gtk_shells);
	wl_global_create(s->display, &org_kde_kwin_appmenu_manager_interface, 2, s, kde_bind);
	wl_global_create(s->display, &gtk_shell1_interface, 4, s, gtk_bind);
}
