import { votePercentage } from "../../lib/trueFalseGame";

export default function VoteBoard({ round, interactive = false, disabled = false, saving = false, onVote }) {
  const showResults = Number.isFinite(round?.true_count) && Number.isFinite(round?.false_count);
  const total = round?.total_votes || 0;
  return <div className="tf-vote-board" role="group" aria-label={interactive ? "Is the story true or false?" : "Audience votes"}>
    {[true, false].map((choice) => {
      const count = choice ? round?.true_count : round?.false_count;
      const selected = round?.my_vote === choice;
      const content = <>
        <span className="tf-vote-symbol" aria-hidden="true">{choice ? "✓" : "×"}</span>
        <strong>{choice ? "TRUE" : "FALSE"}</strong>
        <span className="tf-vote-caption">{selected ? "Your vote" : interactive ? "Cast your vote" : "Audience choice"}</span>
        {showResults && <div className="tf-vote-result"><span>{count} {count === 1 ? "vote" : "votes"}</span><b>{votePercentage(count, total)}%</b><div className="tf-vote-track"><i style={{ width: `${votePercentage(count, total)}%` }} /></div></div>}
      </>;
      const className = `tf-vote-side is-${choice ? "true" : "false"}${selected ? " is-selected" : ""}`;
      return interactive
        ? <button key={String(choice)} type="button" className={className} aria-pressed={selected} disabled={disabled || saving} onClick={() => onVote(choice)}>{content}</button>
        : <div key={String(choice)} className={className}>{content}</div>;
    })}
  </div>;
}
