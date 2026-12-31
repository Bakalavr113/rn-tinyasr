FROM debian:bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends g++ openjdk-17-jdk-headless && rm -rf /var/lib/apt/lists/*
ENV JAVA_HOME=/usr/lib/jvm/default-check
RUN ln -s "$(dirname "$(dirname "$(readlink -f "$(command -v javac)")")")" "$JAVA_HOME" && test -f "$JAVA_HOME/include/jni.h"
USER 65534:65534
WORKDIR /tmp
