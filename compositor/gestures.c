// Trackpad gestures.
//
// libinput reports swipes, pinches and holds with the number of fingers. Three or more fingers (four, if Settings ›
// Trackpad says so) belong to the desktop, like on a Mac: Mission Control, switching Spaces, Launchpad, Show
// Desktop. Those are sent to the window manager as {"ev":"gesture",…} lines (main/session/wm.js decides what they
// do) and the app under the pointer never sees them. Fewer fingers, or any gesture while no window manager is
// connected, go on to the app through the pointer-gestures protocol: pinch to zoom in a browser or an image viewer.
#include "liquid.h"
#include <wlr/types/wlr_pointer.h>
#include <wlr/types/wlr_pointer_gestures_v1.h>

static bool claim(struct server *s, uint32_t fingers) {
	return s->gestures_on && wm_connected(s) && (int)fingers >= s->gesture_fingers;
}

static void swipe_begin(struct wl_listener *l, void *data) {
	struct server *s = wl_container_of(l, s, swipe_begin);
	struct wlr_pointer_swipe_begin_event *ev = data;
	s->gesture_ours = claim(s, ev->fingers);
	if (s->gesture_ours) ipc_send(s, "{\"ev\":\"gesture\",\"kind\":\"swipe\",\"phase\":\"begin\",\"fingers\":%u}", ev->fingers);
	else wlr_pointer_gestures_v1_send_swipe_begin(s->gestures, s->seat, ev->time_msec, ev->fingers);
}
static void swipe_update(struct wl_listener *l, void *data) {
	struct server *s = wl_container_of(l, s, swipe_update);
	struct wlr_pointer_swipe_update_event *ev = data;
	if (s->gesture_ours) ipc_send(s, "{\"ev\":\"gesture\",\"kind\":\"swipe\",\"phase\":\"update\",\"fingers\":%u,\"dx\":%.2f,\"dy\":%.2f}", ev->fingers, ev->dx, ev->dy);
	else wlr_pointer_gestures_v1_send_swipe_update(s->gestures, s->seat, ev->time_msec, ev->dx, ev->dy);
}
static void swipe_end(struct wl_listener *l, void *data) {
	struct server *s = wl_container_of(l, s, swipe_end);
	struct wlr_pointer_swipe_end_event *ev = data;
	if (s->gesture_ours) ipc_send(s, "{\"ev\":\"gesture\",\"kind\":\"swipe\",\"phase\":\"end\",\"cancelled\":%s}", ev->cancelled ? "true" : "false");
	else wlr_pointer_gestures_v1_send_swipe_end(s->gestures, s->seat, ev->time_msec, ev->cancelled);
	s->gesture_ours = false;
}

static void pinch_begin(struct wl_listener *l, void *data) {
	struct server *s = wl_container_of(l, s, pinch_begin);
	struct wlr_pointer_pinch_begin_event *ev = data;
	s->gesture_ours = claim(s, ev->fingers);
	if (s->gesture_ours) ipc_send(s, "{\"ev\":\"gesture\",\"kind\":\"pinch\",\"phase\":\"begin\",\"fingers\":%u}", ev->fingers);
	else wlr_pointer_gestures_v1_send_pinch_begin(s->gestures, s->seat, ev->time_msec, ev->fingers);
}
static void pinch_update(struct wl_listener *l, void *data) {
	struct server *s = wl_container_of(l, s, pinch_update);
	struct wlr_pointer_pinch_update_event *ev = data;
	// (scale is the whole gesture's so far: 1 at the start, below 1 pinching in, above spreading out)
	if (s->gesture_ours) ipc_send(s, "{\"ev\":\"gesture\",\"kind\":\"pinch\",\"phase\":\"update\",\"fingers\":%u,\"dx\":%.2f,\"dy\":%.2f,\"scale\":%.4f}", ev->fingers, ev->dx, ev->dy, ev->scale);
	else wlr_pointer_gestures_v1_send_pinch_update(s->gestures, s->seat, ev->time_msec, ev->dx, ev->dy, ev->scale, ev->rotation);
}
static void pinch_end(struct wl_listener *l, void *data) {
	struct server *s = wl_container_of(l, s, pinch_end);
	struct wlr_pointer_pinch_end_event *ev = data;
	if (s->gesture_ours) ipc_send(s, "{\"ev\":\"gesture\",\"kind\":\"pinch\",\"phase\":\"end\",\"cancelled\":%s}", ev->cancelled ? "true" : "false");
	else wlr_pointer_gestures_v1_send_pinch_end(s->gestures, s->seat, ev->time_msec, ev->cancelled);
	s->gesture_ours = false;
}

// holds (fingers resting on the pad, which stops kinetic scrolling) are always the app's
static void hold_begin(struct wl_listener *l, void *data) {
	struct server *s = wl_container_of(l, s, hold_begin);
	struct wlr_pointer_hold_begin_event *ev = data;
	wlr_pointer_gestures_v1_send_hold_begin(s->gestures, s->seat, ev->time_msec, ev->fingers);
}
static void hold_end(struct wl_listener *l, void *data) {
	struct server *s = wl_container_of(l, s, hold_end);
	struct wlr_pointer_hold_end_event *ev = data;
	wlr_pointer_gestures_v1_send_hold_end(s->gestures, s->seat, ev->time_msec, ev->cancelled);
}

void gestures_init(struct server *s) {
	s->gestures = wlr_pointer_gestures_v1_create(s->display);
	s->gestures_on = true;
	s->gesture_fingers = 3;
	struct wlr_cursor *c = s->cursor;
	s->swipe_begin.notify = swipe_begin; wl_signal_add(&c->events.swipe_begin, &s->swipe_begin);
	s->swipe_update.notify = swipe_update; wl_signal_add(&c->events.swipe_update, &s->swipe_update);
	s->swipe_end.notify = swipe_end; wl_signal_add(&c->events.swipe_end, &s->swipe_end);
	s->pinch_begin.notify = pinch_begin; wl_signal_add(&c->events.pinch_begin, &s->pinch_begin);
	s->pinch_update.notify = pinch_update; wl_signal_add(&c->events.pinch_update, &s->pinch_update);
	s->pinch_end.notify = pinch_end; wl_signal_add(&c->events.pinch_end, &s->pinch_end);
	s->hold_begin.notify = hold_begin; wl_signal_add(&c->events.hold_begin, &s->hold_begin);
	s->hold_end.notify = hold_end; wl_signal_add(&c->events.hold_end, &s->hold_end);
}

/** For tools/wl-test.sh (testgesture): a whole swipe or pinch, in `steps` even updates, as if a trackpad made it. */
void test_gesture(struct server *s, bool pinch, int fingers, double dx, double dy, double scale, int steps) {
	if (steps < 1) steps = 1;
	uint32_t t = (uint32_t)now_ms();
	if (!pinch) {
		struct wlr_pointer_swipe_begin_event b = { .time_msec = t, .fingers = fingers };
		swipe_begin(&s->swipe_begin, &b);
		for (int i = 0; i < steps; i++) {
			struct wlr_pointer_swipe_update_event u = { .time_msec = t + i, .fingers = fingers, .dx = dx / steps, .dy = dy / steps };
			swipe_update(&s->swipe_update, &u);
		}
		struct wlr_pointer_swipe_end_event e = { .time_msec = t + steps };
		swipe_end(&s->swipe_end, &e);
		return;
	}
	struct wlr_pointer_pinch_begin_event b = { .time_msec = t, .fingers = fingers };
	pinch_begin(&s->pinch_begin, &b);
	for (int i = 1; i <= steps; i++) {
		struct wlr_pointer_pinch_update_event u = { .time_msec = t + i, .fingers = fingers, .scale = 1 + (scale - 1) * i / steps };
		pinch_update(&s->pinch_update, &u);
	}
	struct wlr_pointer_pinch_end_event e = { .time_msec = t + steps };
	pinch_end(&s->pinch_end, &e);
}
