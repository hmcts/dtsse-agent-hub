-- The cluster whose orchestrator claimed a run and applied its Job. Only that cluster's orchestrator judges whether the
-- Job is still there, so a run started before a switchover is left to finish on the cluster it started on.
ALTER TABLE visual_regression_run ADD COLUMN cluster text;
