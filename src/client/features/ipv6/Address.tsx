import { Fragment } from "react";

// An IPv6 address that wraps after a colon rather than in the middle of a group.
export function Address({ ip }: { ip: string }) {
  return (
    <span className="break-words">
      {ip.split(":").map((group, i) => (
        <Fragment key={i}>
          {i > 0 && (
            <>
              :<wbr />
            </>
          )}
          {group}
        </Fragment>
      ))}
    </span>
  );
}
