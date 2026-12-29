// The window manager's socket ($LIQUID_WM_SOCKET; main/session/compositor.js is the other end).
//
// The window manager sends one command per line, words separated by spaces (text that may hold spaces is sent as
// hex). The compositor answers with one JSON object per line: events ({"ev": …}) and replies to the commands that
// take a sequence number ({"re": seq, …}). One window manager at a time: a new connection replaces the old one
// (LiquidDesktop restarting after a crash) and is told about every window there is. Tools get a socket of their
// own ($LIQUID_TOOL_SOCKET, liquid-wm.*.tools.sock), for the requests that only read, and the keyboard layout
// (see tool_commands).
//
//   hello                                      → {"ev":"hello"}, {"ev":"outputs"}, {"ev":"new"} per window
//   role ID desktop|shell|window|other|hidden  what a window is (stacking layer and behaviour)
//   geom ID X Y W H TB                         where it is, its size, and the height of its title bar
//   move ID X Y                                its place only (dragging)
//   frame FRAME ID                             FRAME is the title bar of window ID (0: none)
//   stack ID…                                  the windows, bottom to top
//   show ID 0|1 · focus ID · close ID · kill ID · states ID MAX FULL TILED
//   input ID FULL [X Y W H]…                   where a shell takes clicks (FULL 1: everywhere)
//   blur ID [X Y W H R O G]…                   a shell's glass: blur behind each, corner radius R, opacity O,
//                                              G 1: Liquid Glass (a refracting rim)
//   winglass 0|1                               app windows' blur refracts at its rim too
//   globalmenu 0|1                             offer GTK apps to show their menu bar in ours (compositor/appmenu.c)
//   winfx ID BLUR RADIUS SHADOW                a window's own blur behind it, rounded corners, shadow
//   binds NAME:MODS:KEYSYM…                    global shortcuts ({"ev":"key","name":…} when pressed)
//   kbgrab 0|1 · track 0|1 · edges TOP BOTTOM · locked 0|1 · workarea X Y W H [X Y W H]…
//   hit SEQ X Y (which window takes the pointer there) · pointer SEQ · idletime SEQ · outputs SEQ · devices SEQ · ping SEQ
//   output-set SEQ NAME EN W H HZ X Y SCALE ROT PRIMARY[;…] · power 0|1
//   capture SEQ ID PATH · capture-output SEQ NAME PATH   (raw ARGB pixels written to PATH)
//   cursor SIZE THEME · type HEX · paste 0|1 · accessx STICKY SLOW BOUNCE SLOW_MS BOUNCE_MS · warp X Y
//   testclick X Y 1|0|2                         the left button down / up at X Y, or only moving there (tools socket
//                                               too, with LIQUID_TEST_INPUT)
//   input-config DEVICE_HEX SPEED ACCEL NATURAL SCROLL LEFT MIDDLE TAP DWT TOUCH_NATURAL
//   keymap SEQ LAYOUT [VARIANT [OPTIONS]]       the keyboard layout for every keyboard, "-" for an empty field
//                                               (→ {"re","ok","error"}; {"ev":"keymap",…} tells the window manager).
//                                               Tools may ask too: session/liquid-desktop-keymap
//   android-desktop 0|1 · android-croptop N · android-zoom APP ZOOM
//   gestures 0|1 FINGERS                        trackpad swipes and pinches with that many fingers or more are the
//                                               desktop's ({"ev":"gesture",…}, gestures.c); fewer go to the app
//   nightshift KELVIN                           Night Shift's colour temperature, 0: off (nightshift.c)
//   gamemode ID VRR TEARING                     window ID is a game full screen (0: none): variable refresh rate on its
//                                               monitor, and tearing if it asks for it
//   gametype SEQ ID                             whether the window says it's a game (→ {"re","game"})
//   testgesture swipe|pinch FINGERS DX DY SCALE STEPS   a trackpad gesture, for tests (like testclick)
#include "liquid.h"
#include <wlr/types/wlr_content_type_v1.h>
#include <errno.h>
#include <fcntl.h>
#include <stdarg.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/socket.h>
#include <sys/un.h>
#include <unistd.h>

bool wm_connected(struct server *s) { return s->wm && s->wm->hello; }

void json_str(char *out, size_t len, const char *in) {
	size_t o = 0;
	if (len < 3) { if (len) *out = 0; return; }
	out[o++] = '"';
	for (const unsigned char *p = (const unsigned char *)(in ? in : ""); *p && o + 8 < len; p++) {
		unsigned char c = *p;
		if (c == '"' || c == '\\') { out[o++] = '\\'; out[o++] = c; }
		else if (c == '\n') { out[o++] = '\\'; out[o++] = 'n'; }
		else if (c == '\r') { out[o++] = '\\'; out[o++] = 'r'; }
		else if (c == '\t') { out[o++] = '\\'; out[o++] = 't'; }
		else if (c < 0x20) o += snprintf(out + o, len - o, "\\u%04x", c);
		else out[o++] = c;
	}
	out[o++] = '"';
	out[o] = 0;
}

static void flush_out(struct ipc_client *c) {
	if (!c) return;
	while (c->out_len) {
		ssize_t n = write(c->fd, c->out, c->out_len);
		if (n < 0) {
			if (errno == EAGAIN || errno == EWOULDBLOCK) break;
			return;
		}
		memmove(c->out, c->out + n, c->out_len - n);
		c->out_len -= n;
	}
	wl_event_source_fd_update(c->source, WL_EVENT_READABLE | (c->out_len ? WL_EVENT_WRITABLE : 0));
}

static void vsend(struct ipc_client *c, const char *fmt, va_list ap0) {
	if (!c) return;
	va_list ap;
	va_copy(ap, ap0);
	int n = vsnprintf(NULL, 0, fmt, ap);
	va_end(ap);
	if (n < 0) return;
	// a client that stopped reading (hung) isn't allowed to eat all memory
	if (c->out_len + n + 2 > 64u * 1024 * 1024) return;
	if (c->out_len + n + 2 > c->out_cap) { c->out_cap = (c->out_len + n + 2) * 2; c->out = realloc(c->out, c->out_cap); }
	va_copy(ap, ap0);
	vsnprintf(c->out + c->out_len, n + 1, fmt, ap);
	va_end(ap);
	c->out_len += n;
	c->out[c->out_len++] = '\n';
	flush_out(c);
}

void ipc_send(struct server *s, const char *fmt, ...) {
	va_list ap; va_start(ap, fmt); vsend(s->wm, fmt, ap); va_end(ap);
}
void ipc_reply(struct server *s, const char *fmt, ...) {
	va_list ap; va_start(ap, fmt); vsend(s->replying ? s->replying : s->wm, fmt, ap); va_end(ap);
}
int ipc_current_client(struct server *s) {
	struct ipc_client *c = s->replying ? s->replying : s->wm;
	return c ? c->id : 0;
}
void ipc_reply_to(struct server *s, int id, const char *fmt, ...) {
	struct ipc_client *c = NULL, *t;
	if (s->wm && s->wm->id == id) c = s->wm;
	else wl_list_for_each(t, &s->tools, link) if (t->id == id) c = t;
	if (!id || !c) return;
	va_list ap; va_start(ap, fmt); vsend(c, fmt, ap); va_end(ap);
}

static void unhex(const char *in, char *out, size_t len) {
	size_t o = 0;
	for (; in[0] && in[1] && o + 1 < len; in += 2) {
		unsigned v;
		if (sscanf(in, "%2x", &v) != 1) break;
		out[o++] = (char)v;
	}
	out[o] = 0;
}

static enum view_role role_named(const char *r) {
	if (!strcmp(r, "desktop")) return ROLE_DESKTOP;
	if (!strcmp(r, "shell")) return ROLE_SHELL;
	if (!strcmp(r, "other")) return ROLE_OTHER;
	if (!strcmp(r, "hidden")) return ROLE_HIDDEN;
	return ROLE_WINDOW;
}

// the words of a command, in place
static int split(char *line, char **w, int max) {
	int n = 0;
	for (char *p = strtok(line, " "); p && n < max; p = strtok(NULL, " ")) w[n++] = p;
	return n;
}

extern void set_workareas(struct server *s, struct wlr_box *boxes, int n);

static void command(struct server *s, char *line) {
	char *rest = strchr(line, ' ');
	char *cmd = line;
	if (rest) *rest++ = 0; else rest = "";
	char *w[260];
	char buf[256];
	if (!strcmp(cmd, "hello")) {
		s->wm->hello = true;
		// (locked: LiquidDesktop crashed on the lock screen, and starts again locked)
		ipc_send(s, "{\"ev\":\"hello\",\"version\":1,\"locked\":%s,\"xwayland\":%s,\"display\":\"%s\"}", s->locked ? "true" : "false",
#ifdef HAVE_XWAYLAND
			s->xwayland ? "true" : "false", s->xwayland ? s->xwayland->display_name : ""
#else
			"false", ""
#endif
		);
		static char obuf[65536];
		outputs_json(s, obuf, sizeof obuf);
		ipc_send(s, "{\"ev\":\"outputs\",\"outputs\":%s}", obuf);
		views_send_all(s);
		return;
	}
	if (!strcmp(cmd, "ping")) { ipc_reply(s, "{\"re\":%d}", atoi(rest)); return; }
	int n = split(rest, w, 260);
	struct view *v = n > 0 ? view_by_id(s, (uint32_t)atoi(w[0])) : NULL;
	if (!strcmp(cmd, "role") && v && n >= 2) { view_set_role(v, role_named(w[1])); return; }
	if (!strcmp(cmd, "geom") && v && n >= 6) {
		v->x = atoi(w[1]); v->y = atoi(w[2]); v->w = atoi(w[3]); v->h = atoi(w[4]); v->tb = atoi(w[5]);
		view_apply_geometry(v);
		return;
	}
	if (!strcmp(cmd, "move") && v && n >= 3) {
		v->x = atoi(w[1]); v->y = atoi(w[2]);
		wlr_scene_node_set_position(&v->tree->node, v->x, v->y);
#ifdef HAVE_XWAYLAND
		if (v->type == VIEW_X11) wlr_xwayland_surface_configure(v->xsurface, v->x, v->y + v->tb, v->w, v->h - v->tb > 0 ? v->h - v->tb : 1);
#endif
		return;
	}
	if (!strcmp(cmd, "frame") && v && n >= 2) { view_attach_frame(v, view_by_id(s, (uint32_t)atoi(w[1]))); return; }
	if (!strcmp(cmd, "stack")) {
		uint32_t ids[260];
		for (int i = 0; i < n; i++) ids[i] = (uint32_t)atoi(w[i]);
		view_stack(s, ids, n);
		return;
	}
	if (!strcmp(cmd, "show") && v && n >= 2) { view_set_visible(v, atoi(w[1])); return; }
	if (!strcmp(cmd, "focus")) { view_focus(s, v); return; }
	if (!strcmp(cmd, "close") && v) { view_close(v, false); return; }
	if (!strcmp(cmd, "kill") && v) { view_close(v, true); return; }
	if (!strcmp(cmd, "states") && v && n >= 4) { view_set_states(v, false, atoi(w[1]), atoi(w[2]), atoi(w[3])); return; }
	if (!strcmp(cmd, "input") && v && n >= 2) {
		v->input_full = atoi(w[1]);
		v->ninput = 0;
		for (int i = 2; i + 3 < n && v->ninput < MAX_RECTS; i += 4) v->input[v->ninput++] = (struct rect){ atoi(w[i]), atoi(w[i + 1]), atoi(w[i + 2]), atoi(w[i + 3]) };
		pointer_refocus(s);
		return;
	}
	if (!strcmp(cmd, "winglass") && n >= 1) { views_set_window_glass(s, atoi(w[0])); return; }
	if (!strcmp(cmd, "globalmenu") && n >= 1) { appmenu_offer(s, atoi(w[0])); return; }
	if (!strcmp(cmd, "blur") && v) {
		struct blur_rect r[MAX_RECTS];
		int k = 0;
		for (int i = 1; i + 6 < n && k < MAX_RECTS; i += 7) r[k++] = (struct blur_rect){ atoi(w[i]), atoi(w[i + 1]), atoi(w[i + 2]), atoi(w[i + 3]), atoi(w[i + 4]), (float)atof(w[i + 5]), atoi(w[i + 6]) != 0 };
		view_set_blurs(v, r, k);
		return;
	}
	if (!strcmp(cmd, "winfx") && v && n >= 4) { view_set_fx(v, atoi(w[1]), atoi(w[2]), atoi(w[3])); return; }
	if (!strcmp(cmd, "binds")) {
		free(s->binds);
		s->binds = calloc(n ? n : 1, sizeof *s->binds);
		s->nbinds = 0;
		for (int i = 0; i < n; i++) {
			struct binding *b = &s->binds[s->nbinds];
			unsigned mods, sym;
			char name[32];
			if (sscanf(w[i], "%31[^:]:%u:%u", name, &mods, &sym) != 3) continue;
			snprintf(b->name, sizeof b->name, "%s", name);
			b->mods = mods; b->sym = sym;
			s->nbinds++;
		}
		return;
	}
	if (!strcmp(cmd, "kbgrab")) { s->kb_grab = n && atoi(w[0]); return; }
	if (!strcmp(cmd, "track")) { s->track = n && atoi(w[0]); return; }
	if (!strcmp(cmd, "edges") && n >= 2) { s->edge_top = atoi(w[0]); s->edge_bottom = atoi(w[1]); return; }
	if (!strcmp(cmd, "locked")) { view_set_locked(s, n && atoi(w[0])); return; }
	if (!strcmp(cmd, "gestures") && n >= 2) { s->gestures_on = atoi(w[0]); s->gesture_fingers = atoi(w[1]) >= 4 ? 4 : 3; return; }
	if (!strcmp(cmd, "nightshift") && n >= 1) { nightshift_set(s, atoi(w[0])); return; }
	if (!strcmp(cmd, "gamemode") && n >= 3) {
		s->game_view = (uint32_t)atoi(w[0]); s->game_vrr = atoi(w[1]); s->game_tearing = atoi(w[2]);
		output_game_mode(s);
		return;
	}
	if (!strcmp(cmd, "gametype") && n >= 2) {
		struct view *gv = view_by_id(s, (uint32_t)atoi(w[1]));
		bool game = gv && s->content_type && gv->surface && wlr_surface_get_content_type_v1(s->content_type, gv->surface) == WP_CONTENT_TYPE_V1_TYPE_GAME;
		ipc_reply(s, "{\"re\":%d,\"game\":%s}", atoi(w[0]), game ? "true" : "false");
		return;
	}
	if (!strcmp(cmd, "testgesture") && n >= 6) { test_gesture(s, !strcmp(w[0], "pinch"), atoi(w[1]), atof(w[2]), atof(w[3]), atof(w[4]), atoi(w[5])); return; }
	if (!strcmp(cmd, "workarea")) {
		struct wlr_box b[16];
		int k = 0;
		for (int i = 0; i + 3 < n && k < 16; i += 4) b[k++] = (struct wlr_box){ atoi(w[i]), atoi(w[i + 1]), atoi(w[i + 2]), atoi(w[i + 3]) };
		if (k) liquid_workarea = b[0];
		set_workareas(s, b, k);
		return;
	}
	if (!strcmp(cmd, "pointer") && n >= 1) {
		struct wlr_keyboard *kb = wlr_seat_get_keyboard(s->seat);
		ipc_reply(s, "{\"re\":%d,\"x\":%.1f,\"y\":%.1f,\"buttons\":%u,\"mods\":%u}", atoi(w[0]), s->cursor->x, s->cursor->y, s->buttons, kb ? wlr_keyboard_get_modifiers(kb) : 0);
		return;
	}
	if (!strcmp(cmd, "hit") && n >= 3) {
		// which window (and whether its title bar) takes the pointer at X Y: for tests
		struct wlr_surface *srf = NULL; double sx = 0, sy = 0;
		struct view *hv = view_at(s, atof(w[1]), atof(w[2]), &srf, &sx, &sy);
		bool in_frame = hv && hv->frame && srf && hv->frame->type == VIEW_XDG && hv->frame->xdg && srf == hv->frame->xdg->base->surface;
		// and what the scene alone has on top there (the app can be on top of its own title bar: view_at)
		bool app_on_top = false;
		if (hv && hv->frame) {
			double tx, ty;
			struct wlr_scene_node *top = wlr_scene_node_at(&hv->tree->node, atof(w[1]), atof(w[2]), &tx, &ty);
			struct wlr_scene_tree *t = top ? top->parent : NULL;
			while (t && t != hv->frame->tree && t != hv->tree) t = t->node.parent;
			app_on_top = top && t != hv->frame->tree;
		}
		ipc_reply(s, "{\"re\":%d,\"id\":%u,\"frame\":%s,\"appOnTop\":%s,\"surface\":%s,\"sx\":%.1f,\"sy\":%.1f}", atoi(w[0]),
			hv ? hv->id : 0, in_frame ? "true" : "false", app_on_top ? "true" : "false", srf ? "true" : "false", sx, sy);
		return;
	}
	if (!strcmp(cmd, "testclick") && n >= 3) { test_pointer(s, atof(w[0]), atof(w[1]), atoi(w[2])); return; }
	if (!strcmp(cmd, "warp") && n >= 2) { wlr_cursor_warp(s->cursor, NULL, atof(w[0]), atof(w[1])); pointer_refocus(s); input_drag_follow(s); return; }
	if (!strcmp(cmd, "idletime") && n >= 1) {
		// something keeping the screen on (a video playing, a presentation) counts as activity
		bool inhibited = !wl_list_empty(&s->idle_inhibit->inhibitors);
		ipc_reply(s, "{\"re\":%d,\"idle\":%lld,\"inhibited\":%s}", atoi(w[0]), (long long)(inhibited ? 0 : now_ms() - s->last_input_ms), inhibited ? "true" : "false");
		return;
	}
	if (!strcmp(cmd, "outputs") && n >= 1) {
		static char obuf[65536];
		outputs_json(s, obuf, sizeof obuf);
		ipc_reply(s, "{\"re\":%d,\"outputs\":%s}", atoi(w[0]), obuf);
		return;
	}
	if (!strcmp(cmd, "devices") && n >= 1) {
		static char dbuf[16384];
		input_devices_json(s, dbuf, sizeof dbuf);
		ipc_reply(s, "{\"re\":%d,\"devices\":%s}", atoi(w[0]), dbuf);
		return;
	}
	if (!strcmp(cmd, "keymap") && n >= 2) {
		// "-" for an empty field; only characters layout names use (they are passed on in JSON and to xkbcommon)
		const char *f[3] = { "", "", "" };
		bool bad = false;
		for (int i = 0; i < 3 && i + 1 < n; i++) {
			f[i] = strcmp(w[i + 1], "-") ? w[i + 1] : "";
			if (strspn(f[i], "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789_-+,:.()") != strlen(f[i]) || strlen(f[i]) > 200) bad = true;
		}
		int seq = atoi(w[0]);
		if (bad || !*f[0]) { ipc_reply(s, "{\"re\":%d,\"ok\":false,\"error\":\"%s\"}", seq, *f[0] ? "not a layout name" : "no layout given"); return; }
		if (!input_set_keymap(s, f[0], f[1], f[2])) {
			ipc_reply(s, "{\"re\":%d,\"ok\":false,\"error\":\"unknown layout, variant or options\"}", seq);
			return;
		}
		ipc_reply(s, "{\"re\":%d,\"ok\":true}", seq);
		// (the window manager saves it and shows it in Settings, whoever asked)
		if (wm_connected(s)) ipc_send(s, "{\"ev\":\"keymap\",\"layout\":\"%s\",\"variant\":\"%s\",\"options\":\"%s\"}", f[0], f[1], f[2]);
		return;
	}
	if (!strcmp(cmd, "power") && n >= 1) { outputs_set_power(s, atoi(w[0])); return; }
	if (!strcmp(cmd, "capture") && n >= 3) {
		struct view *cv = view_by_id(s, (uint32_t)atoi(w[1]));
		int cw = 0, ch = 0;
		bool ok = cv && view_capture(cv, w[2], &cw, &ch);
		ipc_reply(s, "{\"re\":%d,\"ok\":%s,\"w\":%d,\"h\":%d}", atoi(w[0]), ok ? "true" : "false", cw, ch);
		return;
	}
	if (!strcmp(cmd, "capture-output") && n >= 3) {
		struct output *o, *hit = NULL;
		wl_list_for_each(o, &s->outputs, link) if (!strcmp(o->wlr->name, w[1]) || (!strcmp(w[1], "*") && o == primary_output(s))) hit = o;
		if (!hit || !hit->wlr->enabled) { ipc_reply(s, "{\"re\":%d,\"ok\":false}", atoi(w[0])); return; }
		output_capture(s, hit, w[2], atoi(w[0]));
		return;
	}
	if (!strcmp(cmd, "cursor") && n >= 1) {
		buf[0] = 0;
		if (n >= 2) snprintf(buf, sizeof buf, "%s", w[1]);
		cursor_reload(s, buf, atoi(w[0]));
		return;
	}
	if (!strcmp(cmd, "type") && n >= 1) {
		char *text = malloc(strlen(w[0]) / 2 + 2);
		unhex(w[0], text, strlen(w[0]) / 2 + 2);
		type_text(s, text);
		free(text);
		return;
	}
	if (!strcmp(cmd, "paste")) { paste_keys(s, n && atoi(w[0])); return; }
	if (!strcmp(cmd, "accessx") && n >= 5) {
		s->sticky = atoi(w[0]); s->slow = atoi(w[1]); s->bounce = atoi(w[2]);
		s->slow_ms = atoi(w[3]); s->bounce_ms = atoi(w[4]);
		if (!s->sticky) s->sticky_latched = 0;
		return;
	}
	if (!strcmp(cmd, "input-config") && n >= 10) {
		char dev[256];
		unhex(w[0], dev, sizeof dev);
		input_configure(s, dev, atof(w[1]), atoi(w[2]), atoi(w[3]), atof(w[4]), atoi(w[5]), atoi(w[6]), atoi(w[7]), atoi(w[8]), atoi(w[9]));
		return;
	}
	if (!strcmp(cmd, "android-desktop") && n >= 1) {
		s->android_desktop = atoi(w[0]);
		return;
	}
	if (!strcmp(cmd, "android-croptop") && n >= 1) { s->android_crop_top = atoi(w[0]); return; }
	if (!strcmp(cmd, "android-zoom") && n >= 2) {
		char app[256];
		unhex(w[0], app, sizeof app);
		android_set_zoom(s, app, atof(w[1]));
		return;
	}
	wlr_log(WLR_DEBUG, "ipc: unknown command %s", cmd);
}

static void client_gone(struct server *s) {
	struct ipc_client *c = s->wm;
	if (!c) return;
	wl_event_source_remove(c->source);
	close(c->fd);
	free(c->in); free(c->out);
	free(c);
	s->wm = NULL;
	// nobody holds these any more
	s->kb_grab = false; s->track = false;
	free(s->binds); s->binds = NULL; s->nbinds = 0;
	wlr_log(WLR_INFO, "the window manager went away: windows are kept until it's back");
}

static int on_client(int fd, uint32_t mask, void *data) {
	struct server *s = data;
	struct ipc_client *c = s->wm;
	if (!c || c->fd != fd) return 0;
	if (mask & WL_EVENT_WRITABLE) flush_out(c);
	if (mask & (WL_EVENT_HANGUP | WL_EVENT_ERROR)) { client_gone(s); return 0; }
	if (!(mask & WL_EVENT_READABLE)) return 0;
	for (;;) {
		if (c->in_len + 65536 > c->in_cap) { c->in_cap = c->in_len + 131072; c->in = realloc(c->in, c->in_cap); }
		ssize_t n = read(fd, c->in + c->in_len, c->in_cap - c->in_len - 1);
		if (n == 0) { client_gone(s); return 0; }
		if (n < 0) { if (errno == EAGAIN || errno == EINTR) break; client_gone(s); return 0; }
		c->in_len += n;
	}
	c->in[c->in_len] = 0;
	char *start = c->in, *nl;
	while ((nl = memchr(start, '\n', c->in + c->in_len - start))) {
		*nl = 0;
		// output-set carries a spec with spaces and semicolons: handled here, before the generic split
		if (!strncmp(start, "output-set ", 11)) {
			char *p = start + 11;
			int seq = atoi(p);
			char *spec = strchr(p, ' ');
			char err[128] = "";
			bool ok = spec && output_configure(s, spec + 1, err, sizeof err);
			char e[200]; json_str(e, sizeof e, err);
			ipc_reply(s, "{\"re\":%d,\"ok\":%s,\"err\":%s}", seq, ok ? "true" : "false", e);
		} else if (*start) command(s, start);
		if (!s->wm) return 0;   // the command closed it
		start = nl + 1;
	}
	size_t left = c->in + c->in_len - start;
	memmove(c->in, start, left);
	c->in_len = left;
	return 0;
}

static int on_accept(int fd, uint32_t mask, void *data) {
	struct server *s = data;
	int cfd = accept4(fd, NULL, NULL, SOCK_CLOEXEC | SOCK_NONBLOCK);
	if (cfd < 0) return 0;
	if (s->wm) client_gone(s);   // a new window manager (LiquidDesktop restarted): it takes over
	struct ipc_client *c = calloc(1, sizeof *c);
	c->fd = cfd;
	c->id = ++s->client_ids;
	c->source = wl_event_loop_add_fd(s->loop, cfd, WL_EVENT_READABLE, on_client, s);
	s->wm = c;
	return 0;
}

/* ------------------------------------------------------------------ the tools socket */
// Test and screenshot tools (tools/wlshot.js, tools/wl-test.sh) connect here instead of to the window manager's
// socket, where a new connection would take over from LiquidDesktop. They may only ask, with one exception: the
// keyboard layout (keymap), which installers and setup tools change with session/liquid-desktop-keymap (under
// Wayland setxkbmap only reaches Xwayland). The socket is in the user's own runtime directory, like the display's.
static const char *const tool_commands[] = { "ping", "pointer", "hit", "idletime", "outputs", "devices", "capture", "capture-output", "keymap", NULL };

static void tool_gone(struct server *s, struct ipc_client *c) {
	if (s->replying == c) s->replying = NULL;
	wl_list_remove(&c->link);
	wl_event_source_remove(c->source);
	close(c->fd);
	free(c->in); free(c->out);
	free(c);
}

static int on_tool(int fd, uint32_t mask, void *data) {
	struct server *s = data;
	struct ipc_client *c = NULL, *t;
	wl_list_for_each(t, &s->tools, link) if (t->fd == fd) c = t;
	if (!c) return 0;
	if (mask & WL_EVENT_WRITABLE) flush_out(c);
	if (mask & (WL_EVENT_HANGUP | WL_EVENT_ERROR)) { tool_gone(s, c); return 0; }
	if (!(mask & WL_EVENT_READABLE)) return 0;
	for (;;) {
		if (c->in_len + 4096 > c->in_cap) { c->in_cap = c->in_len + 8192; c->in = realloc(c->in, c->in_cap); }
		ssize_t n = read(fd, c->in + c->in_len, c->in_cap - c->in_len - 1);
		if (n == 0) { tool_gone(s, c); return 0; }
		if (n < 0) { if (errno == EAGAIN || errno == EINTR) break; tool_gone(s, c); return 0; }
		c->in_len += n;
		if (c->in_len > 65536) { tool_gone(s, c); return 0; }   // no request is that long
	}
	c->in[c->in_len] = 0;
	char *start = c->in, *nl;
	while ((nl = memchr(start, '\n', c->in + c->in_len - start))) {
		*nl = 0;
		size_t len = strcspn(start, " ");
		bool allowed = false;
		for (int i = 0; tool_commands[i]; i++) if (strlen(tool_commands[i]) == len && !strncmp(start, tool_commands[i], len)) allowed = true;
		// a test session (tools/wl-test.sh) also lets its tools click, to try buttons and title bars
		if (len == 9 && !strncmp(start, "testclick", 9) && getenv("LIQUID_TEST_INPUT")) allowed = true;
		if (len == 11 && !strncmp(start, "testgesture", 11) && getenv("LIQUID_TEST_INPUT")) allowed = true;
		if (len == 10 && !strncmp(start, "nightshift", 10) && getenv("LIQUID_TEST_INPUT")) allowed = true;
		if (allowed) { s->replying = c; command(s, start); s->replying = NULL; }
		else wlr_log(WLR_INFO, "tools socket: %.*s isn't allowed there", (int)len, start);
		start = nl + 1;
	}
	size_t left = c->in + c->in_len - start;
	memmove(c->in, start, left);
	c->in_len = left;
	return 0;
}

static int on_tool_accept(int fd, uint32_t mask, void *data) {
	struct server *s = data;
	int cfd = accept4(fd, NULL, NULL, SOCK_CLOEXEC | SOCK_NONBLOCK);
	if (cfd < 0) return 0;
	struct ipc_client *c = calloc(1, sizeof *c);
	c->fd = cfd;
	c->id = ++s->client_ids;
	c->source = wl_event_loop_add_fd(s->loop, cfd, WL_EVENT_READABLE, on_tool, s);
	wl_list_insert(&s->tools, &c->link);
	return 0;
}

static void tools_init(struct server *s, const char *rt, const char *wd) {
	char path[108];
	snprintf(path, sizeof path, "%s/liquid-wm.%s.tools.sock", rt ? rt : "/tmp", wd ? wd : "0");
	unlink(path);
	int fd = socket(AF_UNIX, SOCK_STREAM | SOCK_CLOEXEC | SOCK_NONBLOCK, 0);
	struct sockaddr_un a = { .sun_family = AF_UNIX };
	snprintf(a.sun_path, sizeof a.sun_path, "%s", path);
	if (fd < 0 || bind(fd, (struct sockaddr *)&a, sizeof a) < 0 || listen(fd, 4) < 0) {
		if (fd >= 0) close(fd);
		return;
	}
	s->tool_fd = fd;
	s->tool_path = strdup(path);
	s->tool_source = wl_event_loop_add_fd(s->loop, fd, WL_EVENT_READABLE, on_tool_accept, s);
	setenv("LIQUID_TOOL_SOCKET", path, true);
}

void ipc_init(struct server *s) {
	const char *rt = getenv("XDG_RUNTIME_DIR");
	const char *wd = getenv("WAYLAND_DISPLAY");
	char path[108];
	snprintf(path, sizeof path, "%s/liquid-wm.%s.sock", rt ? rt : "/tmp", wd ? wd : "0");
	unlink(path);
	int fd = socket(AF_UNIX, SOCK_STREAM | SOCK_CLOEXEC | SOCK_NONBLOCK, 0);
	struct sockaddr_un a = { .sun_family = AF_UNIX };
	snprintf(a.sun_path, sizeof a.sun_path, "%s", path);
	if (fd < 0 || bind(fd, (struct sockaddr *)&a, sizeof a) < 0 || listen(fd, 4) < 0) {
		wlr_log(WLR_ERROR, "the window manager's socket %s can't be made: %s", path, strerror(errno));
		if (fd >= 0) close(fd);
		return;
	}
	s->listen_fd = fd;
	s->socket_path = strdup(path);
	s->listen_source = wl_event_loop_add_fd(s->loop, fd, WL_EVENT_READABLE, on_accept, s);
	setenv("LIQUID_WM_SOCKET", path, true);
	tools_init(s, rt, wd);
}
