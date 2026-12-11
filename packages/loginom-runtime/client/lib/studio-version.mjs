// Self-contained so browser procedures can serialize the same classifier.
export function isStudio75(build) {
  return typeof build === 'string' && /^7\.5\.0(?:-(?:alpha|beta)(?:\+build\.[0-9]+)?)?$/.test(build);
}

export function isSupportedStudioBuild(build) {
  return build === '7.4.2' || isStudio75(build);
}

export function withStudio75(procedure) {
  return new Function(`return function ${procedure.name}(...args) {
    const isStudio75 = ${isStudio75.toString()};
    return (${procedure.toString()})(...args);
  }`)();
}
