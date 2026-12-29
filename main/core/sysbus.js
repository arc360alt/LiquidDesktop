// Small helpers for calling system services over D-Bus (the system bus) with dbus-next: for places that normally
// run a command-line tool (udisksctl, upower) and need another way where only the service is installed (FreeTNU
// has UDisks2 and UPower as D-Bus services, without their command-line tools).
let dbus = null;
try { dbus = require('dbus-next'); } catch { dbus = null; }

let bus = null;
function get() {
  if (!dbus) throw new Error('D-Bus isn’t available');
  if (!bus) { bus = dbus.systemBus(); bus.on('error', () => { bus = null; }); }
  return bus;
}

// dbus-next wraps every value of an a{sv} in a Variant: unwrap them so callers get plain values
const plain = (v) => (dbus && v instanceof dbus.Variant ? plain(v.value) : Array.isArray(v) ? v.map(plain)
  : v && typeof v === 'object' && !Buffer.isBuffer(v) ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, plain(x)])) : v);

/** Call a method; resolves with its (unwrapped) return values, as an array. */
async function call(destination, path, iface, member, signature = '', body = []) {
  const r = await get().call(new dbus.Message({ destination, path, interface: iface, member, signature, body }));
  return plain(r.body);
}
/** Every property of one interface of an object, as a plain object. */
async function props(destination, path, iface) {
  return (await call(destination, path, 'org.freedesktop.DBus.Properties', 'GetAll', 's', [iface]))[0] || {};
}
/** An a{sv} of options, from a plain object of booleans and strings. */
function options(o = {}) {
  return Object.fromEntries(Object.entries(o).map(([k, v]) => [k, new dbus.Variant(typeof v === 'boolean' ? 'b' : 's', v)]));
}
/** Is this service on the system bus (running, or startable on demand)? */
async function has(name) {
  try {
    const [owned] = await call('org.freedesktop.DBus', '/org/freedesktop/DBus', 'org.freedesktop.DBus', 'NameHasOwner', 's', [name]);
    if (owned) return true;
    const [names] = await call('org.freedesktop.DBus', '/org/freedesktop/DBus', 'org.freedesktop.DBus', 'ListActivatableNames');
    return names.includes(name);
  } catch { return false; }
}

module.exports = { call, props, options, has, available: () => !!dbus };
