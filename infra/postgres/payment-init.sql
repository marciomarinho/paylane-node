-- Runs on first init of the postgres-payment container (docker-entrypoint-initdb.d).
--
-- The benchmark gets its own database so it can never pollute the demo stack. It generates tens of
-- thousands of payments, and those captures would otherwise flow into the real settlement pipeline —
-- leaving a queue backlog and a A$1M scheme_receivable balance behind for the next person who opened
-- the dashboard. (Which is exactly what happened before this file existed.)
--
-- The schema itself is owned by the service's own migrations, which run at startup against whichever
-- database it is pointed at.
CREATE DATABASE payment_bench;
