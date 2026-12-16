import { useEffect, useState } from "react";
import type { InspectSceneResponse, PublicSceneCard } from "@new-novels/contracts";
import { CloseIcon, EyeIcon } from "./Icons";

interface SceneInspectionDrawerProps {
  open: boolean;
  scenes: PublicSceneCard[];
  resolveBlobUrl: (blobId: string) => string;
  onInspectObject: (sceneKey: string, objectId: string) => Promise<InspectSceneResponse | null>;
  onClose: () => void;
}

export function SceneInspectionDrawer({
  open,
  scenes,
  resolveBlobUrl,
  onInspectObject,
  onClose
}: SceneInspectionDrawerProps) {
  const [inspectingKey, setInspectingKey] = useState<string | null>(null);
  const [resultsByKey, setResultsByKey] = useState<Record<string, InspectSceneResponse>>({});

  useEffect(() => {
    if (!open) return;
    const handleKey = (ev: KeyboardEvent) => {
      if (ev.key === "Escape") onClose();
    };
    window.addEventListener("keydown", handleKey);
    return () => window.removeEventListener("keydown", handleKey);
  }, [open, onClose]);

  if (!open) return null;

  const handleInspect = async (sceneKey: string, objectId: string) => {
    const composite = `${sceneKey}:${objectId}`;
    if (inspectingKey) return;
    setInspectingKey(composite);
    try {
      const res = await onInspectObject(sceneKey, objectId);
      if (res) {
        setResultsByKey((prev) => ({ ...prev, [composite]: res }));
      }
    } finally {
      setInspectingKey(null);
    }
  };

  return (
    <div
      className="drawer-backdrop"
      role="presentation"
      onClick={(ev) => {
        if (ev.target === ev.currentTarget) onClose();
      }}
    >
      <div
        className="drawer-panel"
        role="dialog"
        aria-modal="true"
        aria-label="现场勘查"
      >
        <header className="drawer-head">
          <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
            <EyeIcon />
            <h2>现场勘查</h2>
          </div>
          <button type="button" className="icon-btn" aria-label="关闭现场勘查" onClick={onClose}>
            <CloseIcon small />
          </button>
        </header>

        <div className="drawer-content">
          {scenes.length === 0 ? (
            <p className="muted">当前幕暂无可勘查的独立现场，可先阅读正文或与人物对话推进调查。</p>
          ) : (
            scenes.map((scene) => (
              <section key={scene.key} className="scene-card">
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline", gap: 8 }}>
                  <h3>{scene.title}</h3>
                  <span className="pill">{scene.location}</span>
                </div>
                {scene.illustrationBlobId && (
                  <img
                    className="scene-illustration"
                    src={resolveBlobUrl(scene.illustrationBlobId)}
                    alt={scene.title}
                  />
                )}
                {scene.ambientText && <p className="scene-ambient">{scene.ambientText}</p>}

                <div className="scene-object-list">
                  {scene.objects.map((obj) => {
                    const composite = `${scene.key}:${obj.id}`;
                    const result = resultsByKey[composite];
                    const busy = inspectingKey === composite;
                    return (
                      <div key={obj.id}>
                        <button
                          type="button"
                          className="scene-object-btn"
                          disabled={Boolean(inspectingKey)}
                          onClick={() => void handleInspect(scene.key, obj.id)}
                        >
                          <span>{obj.name}</span>
                          <span className={`pill ${obj.inspected ? "pill-moss" : "pill-brass"}`}>
                            {busy ? "勘查中…" : obj.inspected ? "已勘查" : "检查"}
                          </span>
                        </button>
                        {result && (
                          <div className="scene-inspect-result" role="region" aria-label={`${obj.name} 勘查结果`}>
                            <p style={{ margin: 0 }}>{result.description}</p>
                            {(result.addedClues.length > 0 || result.addedContradictions.length > 0) && (
                              <div className="turn-discovery-strip" style={{ marginTop: 8 }}>
                                {result.addedClues.map((c) => (
                                  <span key={c.key} className="pill pill-moss">
                                    发现线索：{c.title}
                                  </span>
                                ))}
                                {result.addedContradictions.map((c) => (
                                  <span key={c.key} className="pill pill-oxide">
                                    发现矛盾：{c.title}
                                  </span>
                                ))}
                              </div>
                            )}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              </section>
            ))
          )}
        </div>
      </div>
    </div>
  );
}
