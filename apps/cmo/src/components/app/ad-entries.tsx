import { type AdEntry, adLabel } from "../../lib/ads";
import { channelTone } from "../../lib/channels";

export function AdEntries({
  entries,
  openEntry,
}: {
  entries: AdEntry[];
  openEntry: (id: string) => void;
}) {
  return (
    <ul className="list">
      {entries.map((entry) => (
        <li className="crow" key={entry.id}>
          <div className="grow">
            <div className="ads-actions">
              <span className={`tag net-${channelTone(entry.channel)}`}>
                {adLabel(entry)}
              </span>
              <span className="note">
                {entry.adCampaign ? "Campaign created" : "Draft"}
              </span>
            </div>
            <b>{entry.title}</b>
            {entry.searchAd ? (
              <p className="note">
                {entry.searchAd.descriptions[0] ??
                  entry.searchAd.headlines.join(" · ")}
              </p>
            ) : null}
          </div>
          <button
            type="button"
            className="button button-secondary button-small"
            aria-label={`Review ad: ${entry.title}`}
            onClick={() => openEntry(entry.id)}
          >
            Review ad
          </button>
        </li>
      ))}
    </ul>
  );
}
