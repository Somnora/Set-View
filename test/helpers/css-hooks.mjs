// Node loader hooks for the unit tests: a modal module imports its stylesheet
// (`import './styles/x.css'`, which Vite turns into a <link>); under Node that
// import resolves to an empty module, so tests can import modal modules.
export async function load(url, context, nextLoad) {
  if (url.endsWith('.css')) return { format: 'module', source: '', shortCircuit: true };
  return nextLoad(url, context);
}
