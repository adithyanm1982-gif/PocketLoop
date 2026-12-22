'use client';
import { useCallback, useEffect, useState } from 'react';
import { errorMessage } from '@/lib/api';
import { fetchPods, type PodDto } from '@/lib/pod-api';
import { PodMetricsPanel } from './PodMetricsPanel';
import { PodSimulatorPanel } from './PodSimulatorPanel';

/** "Pods & Metrics" tab: owns the pod list (GET /pods) and a counter that tells the metrics panel to refetch after simulator actions. */
export function AdminPodsTab() {
  const [pods, setPods] = useState<PodDto[] | null>(null);
  const [podsError, setPodsError] = useState('');
  const [selected, setSelected] = useState('');
  const [version, setVersion] = useState(0);

  const reloadPods = useCallback(() => {
    setPodsError('');
    fetchPods().then((r) => {
      setPods(r.pods);
      setSelected((cur) => (r.pods.some((p) => p.id === cur) ? cur : (r.pods[0]?.id ?? '')));
      setVersion((v) => v + 1);
    }).catch((e) => setPodsError(errorMessage(e)));
  }, []);
  useEffect(() => { reloadPods(); }, [reloadPods]);

  return (
    <div className="space-y-4">
      <PodSimulatorPanel pods={pods} podsError={podsError} selectedPodId={selected} onSelectPod={setSelected} onReloadPods={reloadPods} onChanged={() => setVersion((v) => v + 1)} />
      <PodMetricsPanel pods={pods} refreshKey={version} />
    </div>
  );
}
