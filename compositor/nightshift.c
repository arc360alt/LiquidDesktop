// Night Shift: warmer colours on every monitor, for everything on it (native apps, games and video included).
//
// The window manager says the colour temperature (nightshift KELVIN; 0 or 6500 and above: off). Where the monitor
// takes a gamma table (most real screens, through DRM) the table does it: whites turn warm without anything being
// drawn on top, screenshots and recordings stay true, and it costs nothing. Where it doesn't (a nested session's
// window, a headless test session, some drivers) a warm veil is laid over that monitor instead, which is close, if
// not as clean: it tints dark colours a little too.
//
// The colour of a temperature: an approximation of a black body's colour (a fit to the CIE 1964 colour matching
// data, as published by Tanner Helland), divided by the colour at 6500 K, so 6500 K changes nothing.
#include "liquid.h"
#include <math.h>
#include <stdlib.h>
#include <wlr/render/color.h>

static void kelvin_rgb(int k, double out[3]) {
	double t = k / 100.0, r, g, b;
	if (t <= 66) r = 255; else r = 329.698727446 * pow(t - 60, -0.1332047592);
	if (t <= 66) g = 99.4708025861 * log(t) - 161.1195681661; else g = 288.1221695283 * pow(t - 60, -0.0755148492);
	if (t >= 66) b = 255; else if (t <= 19) b = 0; else b = 138.5177312231 * log(t - 10) - 305.0447927307;
	// (what 6500 K comes to with the same fit, so that it's white)
	const double w[3] = { 255, 254.1, 250.6 };
	double c[3] = { r, g, b };
	for (int i = 0; i < 3; i++) { double v = c[i] / w[i]; out[i] = v < 0 ? 0 : v > 1 ? 1 : v; }
}

static bool night_on(struct server *s) { return s->night_k > 0 && s->night_k < 6500; }

// the veil over one monitor: normal blending, so it lifts blacks slightly; kept light for that reason
static void place_veil(struct output *o) {
	struct server *s = o->server;
	if (!o->night_veil || !night_on(s) || !o->wlr->enabled) { if (o->veil) wlr_scene_node_set_enabled(&o->veil->node, false); return; }
	struct wlr_box b; wlr_output_layout_get_box(s->layout, o->wlr, &b);
	double m[3]; kelvin_rgb(s->night_k, m);
	// covering white with colour c at opacity a gives 1 - a + a·c. The veil goes only 55% of the way to the warm white
	// m (all the way would grey dark pictures too much), so white should come out as t = 1 - 0.55·(1 - m): blue, the
	// channel that drops most, sets the opacity, and the colour is solved from t (an amber, never a pink)
	double t[3]; for (int i = 0; i < 3; i++) t[i] = 1 - 0.55 * (1 - m[i]);
	double a = 1 - t[2];
	float c[4] = { 1, 1, 1, 0 };
	if (a > 0.001) for (int i = 0; i < 3; i++) { double v = (t[i] - (1 - a)) / a; c[i] = v < 0 ? 0 : v > 1 ? 1 : (float)v; }
	// (premultiplied)
	float col[4] = { c[0] * (float)a, c[1] * (float)a, c[2] * (float)a, (float)a };
	if (!o->veil) o->veil = wlr_scene_rect_create(s->l_veil, b.width, b.height, col);
	else { wlr_scene_rect_set_size(o->veil, b.width, b.height); wlr_scene_rect_set_color(o->veil, col); }
	wlr_scene_node_set_position(&o->veil->node, b.x, b.y);
	wlr_scene_node_set_enabled(&o->veil->node, true);
}

void nightshift_layout(struct server *s) {
	struct output *o;
	wl_list_for_each(o, &s->outputs, link) place_veil(o);
}

void nightshift_set(struct server *s, int kelvin) {
	if (kelvin >= 6500) kelvin = 0;
	if (kelvin && kelvin < 1000) kelvin = 1000;
	if (kelvin == s->night_k) return;
	s->night_k = kelvin;
	struct output *o;
	wl_list_for_each(o, &s->outputs, link) {
		o->night_dirty = true;
		place_veil(o);
		wlr_output_schedule_frame(o->wlr);
	}
}

/** Called with the frame about to be committed, when the temperature changed: the monitor's gamma table. */
void nightshift_apply(struct output *o, struct wlr_output_state *st) {
	struct server *s = o->server;
	o->night_dirty = false;
	if (o->night_veil) return;   // this monitor takes no table: the veil does it
	size_t n = wlr_output_get_gamma_size(o->wlr);
	if (!n) { nightshift_failed(o); return; }
	if (!night_on(s)) { wlr_output_state_set_color_transform(st, NULL); return; }
	double m[3]; kelvin_rgb(s->night_k, m);
	uint16_t *lut = calloc(n * 3, sizeof *lut);
	if (!lut) return;
	for (size_t i = 0; i < n; i++) {
		double v = n > 1 ? (double)i / (n - 1) : 1;
		for (int c = 0; c < 3; c++) lut[c * n + i] = (uint16_t)(v * m[c] * 65535 + 0.5);
	}
	struct wlr_color_transform *tr = wlr_color_transform_init_lut_3x1d(n, lut, lut + n, lut + 2 * n);
	free(lut);
	if (!tr) { nightshift_failed(o); return; }
	wlr_output_state_set_color_transform(st, tr);
	wlr_color_transform_unref(tr);
}

/** The monitor refused the table: a veil from now on. */
void nightshift_failed(struct output *o) {
	if (o->night_veil) return;
	o->night_veil = true;
	wlr_log(WLR_INFO, "output %s: no gamma table, Night Shift is a veil there", o->wlr->name);
	place_veil(o);
}
