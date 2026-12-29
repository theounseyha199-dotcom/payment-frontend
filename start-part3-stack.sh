#!/usr/bin/env bash
set -euo pipefail

# Starts the existing Spring Boot microservices (IAM, Business/Product, Customer, Order)
# alongside the FastAPI Payment Service (Docker Compose).

ISTAD_DIR="/home/seyha/web/spring-microservice/istad-ite-1"
PAYMENT_DIR="/home/seyha/web/ IMPLEMENTATIONWORKFLOW/payment-service"
JAVA25="${JAVA25:-/home/seyha/.gradle/jdks/eclipse_adoptium-25-amd64-linux.2/bin/java}"
JAVA17="${JAVA17:-/usr/lib/jvm/java-21-openjdk/bin/java}"

echo "1. Starting Docker databases & Payment Service..."
docker start ite-postgres mongodb consul-server >/dev/null 2>&1 || true
(cd "$PAYMENT_DIR" && docker compose up -d)

echo "2. Starting Spring Boot IAM (:9000), Product/Business (:8082), Customer (:8084), Order (:9292)..."
cd "$ISTAD_DIR"
set -a
source .local/iam-private.env
source .local/runtime.env
export IAM_PAYMENT_SECRET="${IAM_PAYMENT_SECRET:-dev-payment-secret}"
export IAM_WEB_CLIENT_SECRET="${IAM_WEB_CLIENT_SECRET:-dev-ecommerce-web-secret}"
set +a
mkdir -p .local/logs .local/pids

start_if_down() {
  local name="$1" port="$2" java_bin="$3" jar="$4"
  if curl -sf "http://localhost:${port}/actuator/health" >/dev/null 2>&1 || \
     curl -sf "http://localhost:${port}/oauth2/jwks" >/dev/null 2>&1; then
    echo "   - $name (:$port) already running"
    return
  fi
  nohup "$java_bin" -jar "$jar" > ".local/logs/${name}.log" 2>&1 < /dev/null &
  echo $! > ".local/pids/${name}.pid"
  echo "   - Started $name (:$port) PID $!"
}

start_if_down iam-service 9000 "$JAVA17" microservices/iam-service/iam-main/build/libs/iam-main-0.0.1-SNAPSHOT.jar
for _ in $(seq 1 20); do
  curl -sf http://localhost:9000/oauth2/jwks >/dev/null 2>&1 && break
  sleep 1
done

start_if_down business-service 8082 "$JAVA25" microservices/business-service/business-service-main/build/libs/business-service-main-1.0.0.jar
start_if_down customer-service 8084 "$JAVA25" microservices/customer-service/customer-service-main/build/libs/customer-service-main-1.0.0.jar
start_if_down order-service 9292 "$JAVA25" microservices/order-service/order-service-main/build/libs/order-service-main-1.0.0.jar

echo "3. Waiting for health checks..."
for _ in $(seq 1 30); do
  s1=$(curl -s -o /dev/null -w "%{http_code}" http://localhost:9000/oauth2/jwks || true)
  s2=$(curl -s -o /dev/null -w "%{http_code}" http://localhost:8082/api/products || true)
  s3=$(curl -s -o /dev/null -w "%{http_code}" http://localhost:8084/actuator/health || true)
  s4=$(curl -s -o /dev/null -w "%{http_code}" http://localhost:9292/actuator/health || true)
  s5=$(curl -s -o /dev/null -w "%{http_code}" http://localhost:8000/health || true)
  if [ "$s1" = "200" ] && [ "$s2" = "200" ] && [ "$s3" = "200" ] && [ "$s4" = "200" ] && [ "$s5" = "200" ]; then
    echo "ALL SERVICES READY: IAM=9000 Product=8082 Customer=8084 Order=9292 Payment=8000"
    if [ "${1:-}" = "--wait" ]; then
      wait
    fi
    exit 0
  fi
  sleep 1
done
echo "Status: iam=$s1 product=$s2 customer=$s3 order=$s4 payment=$s5"
if [ "${1:-}" = "--wait" ]; then
  wait
fi
