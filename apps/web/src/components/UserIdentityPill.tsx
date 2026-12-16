import { useState } from "react";
import type { SessionMe } from "@new-novels/contracts";
import { extractMonogram } from "../lib/format";

interface UserIdentityPillProps {
  user: SessionMe["user"];
}

export function UserIdentityPill({ user }: UserIdentityPillProps) {
  const [imgFailed, setImgFailed] = useState(false);
  const showImage = Boolean(user.avatarUrl) && !imgFailed;

  return (
    <div className="user-pill" title={user.email ?? user.displayName}>
      {showImage && user.avatarUrl ? (
        <img
          className="user-avatar"
          src={user.avatarUrl}
          alt={user.displayName}
          onError={() => setImgFailed(true)}
        />
      ) : (
        <span className="user-monogram" aria-hidden="true">
          {extractMonogram(user.displayName)}
        </span>
      )}
      <span className="user-name">{user.displayName}</span>
    </div>
  );
}
