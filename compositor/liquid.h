// liquid-compositor: the Wayland compositor of the LiquidDesktop session.
//
// It does the mechanics only — outputs, surfaces, input, blur, shadows — and leaves every decision to the
// window manager in LiquidDesktop's Electron main process (main/session/wm.js), which connects to the socket in
// $LIQUID_WM_SOCKET (see ipc.c for the protocol). Where windows go, which one has the keyboard, what is on top,
// which keys are shortcuts: all of that comes from there. Without a window manager connected (it is starting, or
// restarting after a crash) new windows are simply shown and focused, so the session never locks up.
//
// Layers, bottom to top: desktop (wallpapers), layer-shell background/bottom, windows, unmanaged (X11 menus and
// tooltips), layer-shell top, shell (menu bar, Dock, popovers), layer-shell overlay, popups, drag icons.
#ifndef LIQUID_H
#define LIQUID_H
#define _GNU_SOURCE
#include <stdbool.h>
#include <stdint.h>
#include <wayland-server-core.h>
#include <wlr/backend.h>
#include <wlr/render/allocator.h>
#include <wlr/render/wlr_renderer.h>
#include <wlr/types/wlr_compositor.h>
#include <wlr/types/wlr_cursor.h>
#include <wlr/types/wlr_keyboard.h>
#include <wlr/types/wlr_output.h>
#include <wlr/types/wlr_output_layout.h>
#include <wlr/types/wlr_seat.h>
#include <wlr/types/wlr_xcursor_manager.h>
#include <wlr/types/wlr_xdg_shell.h>
#include <wlr/types/wlr_layer_shell_v1.h>
#include <wlr/types/wlr_idle_notify_v1.h>
#include <wlr/types/wlr_idle_inhibit_v1.h>
#include <wlr/types/wlr_pointer_constraints_v1.h>
#include <wlr/types/wlr_relative_pointer_v1.h>
#include <wlr/types/wlr_output_management_v1.h>
#include <wlr/util/box.h>
#include <wlr/util/log.h>
#include <scenefx/types/wlr_scene.h>
#include <xkbcommon/xkbcommon.h>
#ifdef HAVE_XWAYLAND
#include <wlr/xwayland.h>
#endif

#define MAX_RECTS 32

enum view_type { VIEW_XDG, VIEW_X11 };
// what the window manager made of a window (role): where it is stacked and how it behaves
enum view_role {
	ROLE_NEW = 0,   // not told yet: managed like a normal window until it is
	ROLE_WINDOW,    // an app's window (native, csd, or one of LiquidDesktop's own app windows)
	ROLE_DESKTOP,   // wallpaper layer, one per monitor
	ROLE_SHELL,     // menu bar / Dock / popovers, one per monitor, mostly click-through
	ROLE_FRAME,     // the title bar LiquidDesktop draws for a native window (rides along inside it)
	ROLE_OTHER,     // shown where it asks, above the windows, never managed (splashes, notifications)
	ROLE_HIDDEN,    // never shown (background helpers)
};

struct server;

struct rect { int x, y, w, h; };
struct blur_rect { int x, y, w, h, r; float o; bool glass; };

struct android;   // android.c

struct view {
	struct wl_list link;          // server.views
	struct server *server;
	uint32_t id;
	enum view_type type;
	enum view_role role;
	struct wlr_xdg_toplevel *xdg;
#ifdef HAVE_XWAYLAND
	struct wlr_xwayland_surface *xsurface;
#endif
	struct wlr_surface *surface;  // the main surface while mapped

	struct wlr_scene_tree *tree;      // the whole window, in its layer: positioned at x, y
	struct wlr_scene_tree *content;   // the app's surfaces (at 0, tb)
	struct wlr_scene_shadow *shadow;
	struct wlr_scene_blur *backblur;  // blur behind the whole window (see winfx)
	struct wlr_scene_tree *blurs;     // shell: blur behind each glass surface (below the shell's own surface)
	struct wlr_scene_blur *blur_nodes[MAX_RECTS];
	int nblur;

	bool mapped, visible, announced;
	bool held;                        // mapped, but not shown yet (an Android window with nothing drawn, a hidden one)
	bool ssd;                         // framed by the desktop, as the window manager was last told (view_ssd)
	int x, y, w, h, tb;               // what the window manager set (layout coordinates); tb = title bar height
	int cw, ch;                       // the app's actual size (its window geometry)
	int sent_w, sent_h;               // last size asked of the app
	bool fx_blur, fx_shadow; int fx_radius;
	struct view *frame;               // the title-bar window inside this one
	struct view *frame_of;            // a title bar: the window it belongs to

	// shell: where it takes clicks (view-local); full = everywhere (a popover is open)
	struct rect input[MAX_RECTS];
	int ninput;
	bool input_full;

	struct android *android;          // Waydroid's per-app windows (android.c)
	struct wlr_ext_foreign_toplevel_handle_v1 *handle;   // how screen sharing (xdg-desktop-portal-wlr) names it

	struct wl_listener map, unmap, commit, destroy;
	struct wl_listener set_title, set_app_id, request_move, request_resize, request_maximize, request_fullscreen, request_minimize;
	struct wl_listener set_parent;
#ifdef HAVE_XWAYLAND
	struct wl_listener associate, dissociate, request_configure, request_activate, set_class, set_hints, set_decorations, set_override_redirect, set_geometry;
#endif
	char *last_title, *last_app;
};

struct unmanaged {   // an X11 override-redirect window (menu, tooltip, drag icon of an X11 app)
	struct wl_list link;
	struct server *server;
#ifdef HAVE_XWAYLAND
	struct wlr_xwayland_surface *xsurface;
#endif
	struct wlr_scene_tree *tree;
	struct wl_listener associate, dissociate, map, unmap, destroy, set_geometry, request_configure, set_override_redirect;
};

struct output {
	struct wl_list link;
	struct server *server;
	struct wlr_output *wlr;
	struct wlr_scene_output *scene_output;
	struct wl_listener frame, request_state, destroy;
	bool primary;
	char *capture_path; int capture_seq, capture_client;   // a screenshot asked for over the socket (ipc.c)
	struct wlr_box usable;                // what layer-shell panels leave free
	// Night Shift (nightshift.c): a gamma table on the monitor itself, or a warm veil over it where it takes none
	bool night_dirty, night_veil;
	struct wlr_scene_rect *veil;
	// Game Mode: variable refresh rate while a game is full screen on this monitor
	bool vrr_dirty, vrr_on;
	// greeter mode (greeter.c): still off, as the boot screen left it, until the login screen has drawn
	bool greeter_off; double greeter_scale; int greeter_w, greeter_h;   // (w, h: a test monitor's size)
};

struct keyboard {
	struct wl_list link;
	struct server *server;
	struct wlr_keyboard *wlr;
	struct wl_listener key, modifiers, destroy;
	bool own_keymap;   // a virtual keyboard (wtype, an on-screen keyboard): keeps the keymap it brought
};

struct binding { char name[32]; uint32_t mods; xkb_keysym_t sym; };

struct ipc_client {
	int fd;
	struct wl_event_source *source;
	char *in; size_t in_len, in_cap;
	char *out; size_t out_len, out_cap;
	bool hello;
	int id;                  // replies that come later (a screenshot) find their client by this
	struct wl_list link;     // server.tools, for a tool's connection
};

enum drag_mode { DRAG_NONE, DRAG_EDGE };

struct server {
	struct wl_display *display;
	struct wl_event_loop *loop;
	struct wlr_backend *backend;
	struct wlr_session *session;
	struct wlr_renderer *renderer;
	struct wlr_allocator *allocator;
	struct wlr_compositor *compositor;
	struct wlr_scene *scene;
	struct wlr_scene_output_layout *scene_layout;
	struct wlr_output_layout *layout;
	struct wl_list outputs;
	struct wlr_xdg_shell *xdg_shell;
	struct wlr_layer_shell_v1 *layer_shell;
	struct wlr_seat *seat;
	struct wlr_cursor *cursor;
	struct wlr_xcursor_manager *xcursor;
	char cursor_theme[128]; int cursor_size;
	struct wlr_idle_notifier_v1 *idle_notifier;
	struct wlr_idle_inhibit_manager_v1 *idle_inhibit;
	struct wlr_pointer_constraints_v1 *constraints;
	struct wlr_pointer_constraint_v1 *active_constraint;
	struct wlr_relative_pointer_manager_v1 *relative;
	struct wlr_output_manager_v1 *output_manager;
#ifdef HAVE_XWAYLAND
	struct wlr_xwayland *xwayland;
	struct wl_listener xwayland_ready, xwayland_new_surface;
#endif
	struct wl_list unmanaged;

	struct wlr_scene_tree *l_desktop, *l_bottom, *l_windows, *l_unmanaged, *l_top, *l_shell, *l_overlay, *l_popups, *l_drag;

	struct wl_list views;
	struct wl_list keyboards;
	uint32_t next_id;
	struct view *focused;          // has the keyboard
	struct view *pointer_view;     // under the pointer
	struct wlr_surface *focused_surface;

	// interactive things
	bool kb_grab;                  // Alt+Tab held: every key goes to the window manager
	bool track;                    // a drag in the window manager: pointer motion is sent to it
	uint32_t buttons;              // pressed mouse buttons (bit per button)
	struct binding *binds; int nbinds;
	bool edge_top, edge_bottom; struct wl_event_source *edge_timer; int edge_side;
	int64_t last_input_ms;
	bool screens_off;                 // the window manager put the monitors to sleep (power 0): input wakes them
	bool locked;

	// accessibility (AccessX done here: xkbcommon has none)
	bool sticky, slow, bounce; int slow_ms, bounce_ms;
	uint32_t sticky_latched;       // modifiers latched by Sticky Keys
	uint32_t last_key; int64_t last_key_ms;

	struct wlr_keyboard type_kb;   // types text (Emoji & Symbols) with keymaps of its own
	bool type_kb_ready;

	struct ipc_client *wm;
	int listen_fd;
	struct wl_event_source *listen_source;
	char *socket_path;
	// the tools socket: read-only requests from test and screenshot tools (tools/wlshot.js), next to the window manager
	struct wl_list tools;
	int tool_fd;
	struct wl_event_source *tool_source;
	char *tool_path;
	struct ipc_client *replying;   // whose command is running: its replies go back to it
	int client_ids;
	struct wl_event_source *tick;

	// trackpad gestures (gestures.c): three or more fingers are the desktop's, fewer go on to the app
	struct wlr_pointer_gestures_v1 *gestures;
	bool gestures_on;              // the window manager wants them (gestures 0|1)
	int gesture_fingers;           // how many fingers make a desktop gesture (3 or 4)
	bool gesture_ours;             // the gesture going on now is the desktop's
	struct wl_listener swipe_begin, swipe_update, swipe_end, pinch_begin, pinch_update, pinch_end, hold_begin, hold_end;

	int night_k;                   // Night Shift's colour temperature in kelvin (0: off)
	struct wlr_scene_tree *l_veil; // above everything: Night Shift's veil on monitors without a gamma table
	struct wlr_scene_rect *lock_cover;   // locked: nothing but the shell (the lock screen) is shown, whatever happens to it

	// Game Mode: a game full screen gets variable refresh rate and, if it asks, tearing (no waiting for vblank)
	uint32_t game_view; bool game_vrr, game_tearing;
	struct wlr_tearing_control_manager_v1 *tearing;
	struct wlr_content_type_manager_v1 *content_type;
	struct wlr_ext_foreign_toplevel_list_v1 *toplevels;

	bool no_blur;                  // software rendering: no blur (too slow on the CPU)
	// greeter mode (--greeter, greeter.c): the login screen's compositor, waiting for its first frame
	bool greeter, greeter_waiting, greeter_mapped;
	struct wl_event_source *greeter_timer, *greeter_pump;
	bool window_glass;             // app windows' blur gets the Liquid Glass rim too (winglass)
	bool android_desktop;          // Waydroid's whole-screen window may be shown (android.c)
	int android_crop_top;

	struct wl_listener new_output, new_input, new_xdg_toplevel, new_xdg_popup, new_layer_surface, new_decoration;
	struct wl_listener cursor_motion, cursor_motion_absolute, cursor_button, cursor_axis, cursor_frame;
	struct wl_listener request_cursor, request_set_selection, request_set_primary_selection, request_start_drag, start_drag;
	struct wl_listener new_constraint, request_cursor_shape, new_inhibitor, request_activate, new_virtual_keyboard;
	struct wl_listener output_manager_apply, output_manager_test, layout_change;
};

/* main.c */
int64_t now_ms(void);
struct output *primary_output(struct server *s);
void layer_arrange(struct server *s);
void output_turn_on(struct wlr_output *wo);
void greeter_init(struct server *s);
void greeter_box(struct server *s, struct wlr_box *b);
void greeter_reveal(struct server *s, const char *why);
void greeter_commit(struct view *v, int w, int h);
void greeter_title(struct view *v);
void update_workareas(struct server *s);

/* view.c */
void view_init(struct server *s);
struct view *view_by_id(struct server *s, uint32_t id);
struct view *view_from_toplevel(struct server *s, struct wlr_xdg_toplevel *t);
bool decoration_wants_frame(struct server *s, struct wlr_xdg_toplevel *t);   // main.c
void view_decoration_changed(struct view *v);
void set_workareas(struct server *s, struct wlr_box *boxes, int n);
void view_apply_geometry(struct view *v);
void view_set_role(struct view *v, enum view_role role);
void view_set_visible(struct view *v, bool on);
void view_focus(struct server *s, struct view *v);
void view_close(struct view *v, bool kill);
void view_set_states(struct view *v, bool activated, bool maximized, bool fullscreen, bool tiled);
void view_set_fx(struct view *v, bool blur, int radius, bool shadow);
void view_set_blurs(struct view *v, struct blur_rect *r, int n);
void views_set_window_glass(struct server *s, bool on);
void view_attach_frame(struct view *frame, struct view *to);
void view_stack(struct server *s, uint32_t *ids, int n);
const char *view_title(struct view *v);
const char *view_app_id(struct view *v);
void view_announce(struct view *v);
struct view *view_at(struct server *s, double lx, double ly, struct wlr_surface **surface, double *sx, double *sy);
bool view_capture(struct view *v, const char *path, int *w, int *h);
void popups_reposition(struct server *s);
struct wlr_surface *layer_surface_at(struct server *s, double lx, double ly, double *sx, double *sy, bool top);
void views_send_all(struct server *s);

/* input.c */
void input_init(struct server *s);
void cursor_reload(struct server *s, const char *theme, int size);
void pointer_refocus(struct server *s);
void test_pointer(struct server *s, double x, double y, int state);
void input_drag_follow(struct server *s);
void keyboard_focus_surface(struct server *s, struct wlr_surface *surface);
void type_text(struct server *s, const char *utf8);
void paste_keys(struct server *s, bool shift);
void input_configure(struct server *s, const char *device, double speed, bool accel, bool natural, double scroll, bool left, bool middle, bool tap, bool dwt, bool touch_natural);
void input_devices_json(struct server *s, char *buf, size_t len);
void input_reapply_all(struct server *s);
bool input_set_keymap(struct server *s, const char *layout, const char *variant, const char *options);

/* output.c */
void output_init(struct server *s);
void outputs_json(struct server *s, char *buf, size_t len);
bool output_configure(struct server *s, const char *spec, char *err, size_t errlen);
void outputs_set_power(struct server *s, bool on);
void output_capture(struct server *s, struct output *o, const char *path, int seq);
void output_game_mode(struct server *s);   // Game Mode changed: variable refresh where the game is

/* gestures.c */
void gestures_init(struct server *s);
void test_gesture(struct server *s, bool pinch, int fingers, double dx, double dy, double scale, int steps);

/* nightshift.c */
void nightshift_set(struct server *s, int kelvin);
void nightshift_layout(struct server *s);
void nightshift_apply(struct output *o, struct wlr_output_state *st);   // into a frame about to be committed
void nightshift_failed(struct output *o);                             // the monitor refused the table

/* the lock (view.c): while locked only the shell layer is shown, and only it takes the keyboard */
void view_set_locked(struct server *s, bool on);

/* ipc.c */
void ipc_init(struct server *s);
void ipc_send(struct server *s, const char *fmt, ...) __attribute__((format(printf, 2, 3)));
// a reply to the command running now (the window manager's or a tool's)
void ipc_reply(struct server *s, const char *fmt, ...) __attribute__((format(printf, 2, 3)));
// a reply that comes later, to the client that asked (0 or gone: nobody)
void ipc_reply_to(struct server *s, int client, const char *fmt, ...) __attribute__((format(printf, 3, 4)));
int ipc_current_client(struct server *s);
void json_str(char *out, size_t len, const char *in);   // a JSON string literal (with quotes)
bool wm_connected(struct server *s);

/* appmenu.c: where native Wayland apps publish their menu bars (KDE appmenu, gtk_shell1) */
void appmenu_init(struct server *s);
void appmenu_announce(struct view *v);
void appmenu_offer(struct server *s, bool on);

/* android.c */
bool android_wants(struct view *v);
void android_attach(struct view *v);
void android_detach(struct view *v);
void android_commit(struct view *v);
void android_frame(struct server *s);
bool android_hidden(struct view *v);
bool android_has_content(struct view *v);
double android_zoom_of(struct view *v);
void view_release(struct view *v);
void view_client_size(struct view *v, int w, int h);
extern struct wlr_box liquid_workarea;
void android_resize(struct view *v, int w, int h);
struct wlr_surface *android_surface_at(struct view *v, double vx, double vy, double *sx, double *sy);
void android_set_zoom(struct server *s, const char *app, double zoom);
void android_size(struct view *v, int *w, int *h);

#endif
