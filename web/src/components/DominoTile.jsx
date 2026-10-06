// A domino face: top half = executions, bottom half = impact (1–6 pips).
const FACES = {
  1: [4],
  2: [0, 8],
  3: [0, 4, 8],
  4: [0, 2, 6, 8],
  5: [0, 2, 4, 6, 8],
  6: [0, 2, 3, 5, 6, 8],
};

function Face({ count, filled = count }) {
  if (count > 6) {
    return (
      <div className="face text">
        <b>{filled}</b>
        <span>/{count}</span>
      </div>
    );
  }
  const cells = FACES[count] || [];
  return (
    <div className="face">
      {Array.from({ length: 9 }, (_, i) => {
        const order = cells.indexOf(i);
        if (order === -1) return <i key={i} />;
        return <i key={i} className={order < filled ? 'pip' : 'pip hollow'} />;
      })}
    </div>
  );
}

export default function DominoTile({ top, topDone, bottom, state, size = 'md', title }) {
  return (
    <div className={`tile ${size} s-${state}`} title={title}>
      <Face count={top} filled={topDone} />
      <div className="bar" />
      <Face count={bottom} />
    </div>
  );
}
