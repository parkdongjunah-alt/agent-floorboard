// Тесты камеры: голые "three" и "three/addons/…" → файлы из web/vendor (как import map в index.html)
const V = new URL('../../vendor/three/', import.meta.url);
export async function resolve(spec, ctx, next) {
  if (spec === 'three') return { url: new URL('build/three.module.min.js', V).href, shortCircuit: true };
  if (spec.startsWith('three/addons/')) return { url: new URL('examples/jsm/' + spec.slice('three/addons/'.length), V).href, shortCircuit: true };
  return next(spec, ctx);
}
