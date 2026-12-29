#!/usr/bin/env bash
set -euo pipefail

# Stops all Part 3 background services (Spring Boot JARs, Next.js dev server, FastAPI Payment Service).

ISTAD_DIR="/home/seyha/web/spring-microservice/istad-ite-1"
PAYMENT_DIR="/home/seyha/web/ IMPLEMENTATIONWORKFLOW/payment-service"

echo "1. Stopping Spring Boot microservices (IAM :9000, Product :8082, Customer :8084, Order :9292)..."
if [ -d "$ISTAD_DIR/.local/pids" ]; then
  for pidfile in "$ISTAD_DIR/.local/pids"/*.pid; do
    [ -f "$pidfile" ] || continue
    pid=$(cat "$pidfile" 2>/dev/null || true)
    if [ -n "${pid:-}" ] && kill -0 "$pid" 2>/dev/null; then
      kill "$pid" 2>/dev/null || true
      echo "   - Stopped $(basename "$pidfile" .pid) (PID $pid)"
    fi
    rm -f "$pidfile"
  done
fi

for port in 9000 8082 8084 9292 3000; do
  pids=$(ss -tlnp 2>/dev/null | grep -E ":${port}\b" | grep -oE 'pid=[0-9]+' | cut -d= -f2 | sort -u || true)
  for pid in $pids; do
    kill "$pid" 2>/dev/null || true
    echo "   - Stopped process on port :$port (PID $pid)"
  done
done

echo "2. Stopping FastAPI Payment Service container (:8000)..."
(cd "$PAYMENT_DIR" && docker compose stop api >/dev/null 2>&1 || true)

echo "Done. All Part 3 app ports (3000, 8000, 8082, 8084, 9000, 9292) stopped."
echo "(PostgreSQL & MongoDB containers stay intact with your data.)"
