# liquid-compositor: LiquidDesktop's Wayland compositor (wlroots + SceneFX for blur, shadows and rounded corners).
#   meson setup build && meson compile -C build      (tools/build-compositor.sh does this)
project('liquid-compositor', 'c', version: '1.0', license: 'MIT', default_options: ['c_std=gnu11', 'warning_level=2', 'buildtype=release'])
add_project_arguments('-Wno-unused-parameter', '-Wno-missing-field-initializers', '-DWLR_USE_UNSTABLE', language: 'c')

# SceneFX first: it replaces wlroots' scene graph, so its symbols must win. When the system lacks wlroots 0.20 (only a
# few distros package it), the wrap in subprojects/ fetches and builds it, statically.
fx_opts = ['default_library=static', 'examples=false', 'werror=false']   # a newer libinput or compiler mustn't stop the build
wlroots = dependency('wlroots-0.20', fallback: 'wlroots', default_options: fx_opts)
# SceneFX is always built here, patched for Liquid Glass (subprojects/packagefiles/scenefx-liquid-glass.patch);
# -Dsystem_scenefx=true uses the system's instead, which blurs without the refracting rim
if get_option('system_scenefx')
  scenefx = dependency('scenefx-0.5')
else
  scenefx = subproject('scenefx', default_options: fx_opts).get_variable('scenefx')
endif
# Built here, both are static, and SceneFX carries its own copies of a few wlroots functions: the linker then sees
# each twice. SceneFX comes first on the command line, so its copy is the one kept, as with shared libraries.
link_args = []
if scenefx.type_name() == 'internal' and wlroots.type_name() == 'internal'
  link_args += '-Wl,--allow-multiple-definition'
endif
deps = [
  scenefx, wlroots,
  dependency('wayland-server'),
  dependency('xkbcommon'),
  dependency('libinput'),
  meson.get_compiler('c').find_library('m', required: false),   # Night Shift's colour of a temperature
  dependency('pixman-1'),
  dependency('libdrm').partial_dependency(compile_args: true, includes: true),
]
xcb = dependency('xcb', required: false)
icccm = dependency('xcb-icccm', required: false)
if wlroots.get_variable(pkgconfig: 'have_xwayland', internal: 'have_xwayland', default_value: 'false') == 'true' and xcb.found() and icccm.found()
  add_project_arguments('-DHAVE_XWAYLAND', language: 'c')
  deps += [xcb, icccm]
endif

# the protocols' server headers, made by wayland-scanner
wl_protocols = dependency('wayland-protocols').get_variable(pkgconfig: 'pkgdatadir')
scanner = find_program(dependency('wayland-scanner', native: true).get_variable(pkgconfig: 'wayland_scanner'))
protos = {
  'xdg-shell-protocol': wl_protocols / 'stable/xdg-shell/xdg-shell.xml',
  'wlr-layer-shell-unstable-v1-protocol': 'protocols/wlr-layer-shell-unstable-v1.xml',
  'wlr-output-power-management-unstable-v1-protocol': 'protocols/wlr-output-power-management-unstable-v1.xml',
  'kde-appmenu-protocol': 'protocols/kde-appmenu.xml',
  'gtk-shell-protocol': 'protocols/gtk-shell.xml',
}
headers = []
foreach name, xml : protos
  headers += custom_target(name + '.h', input: xml, output: name + '.h', command: [scanner, 'server-header', '@INPUT@', '@OUTPUT@'])
endforeach
# the global-menu protocols aren't in wlroots, so their interface tables are compiled here too (compositor/appmenu.c)
foreach name : ['kde-appmenu-protocol', 'gtk-shell-protocol']
  headers += custom_target(name + '.c', input: protos[name], output: name + '.c', command: [scanner, 'private-code', '@INPUT@', '@OUTPUT@'])
endforeach

executable('liquid-compositor',
  ['main.c', 'output.c', 'view.c', 'input.c', 'gestures.c', 'nightshift.c', 'greeter.c', 'ipc.c', 'android.c', 'appmenu.c'] + headers,
  dependencies: deps, link_args: link_args, install: true)
