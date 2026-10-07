// Same palette as the web app.
export const colors = {
  bg: '#0d0e12',
  panel: '#15171d',
  card: '#1a1d24',
  card2: '#20242e',
  line: '#262a33',
  text: '#e7e9ef',
  muted: '#868d9e',
  accent: '#b6f03c',
  accentInk: '#16200a',
  tile: '#f4efe4',
  tileInk: '#1b1b1f',
  locked: '#6b7280',
  standing: '#4f8cff',
  tipping: '#f2b33d',
  fallen: '#34c37a',
  blocked: '#ef5b5b',
  stalled: '#c084fc',
};

export const stateColor = (s) => colors[s] ?? colors.muted;
export const severityColor = { high: colors.blocked, medium: colors.tipping, low: colors.standing };
