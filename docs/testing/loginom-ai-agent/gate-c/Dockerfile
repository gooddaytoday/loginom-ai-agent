FROM ubuntu:24.04
ENV DEBIAN_FRONTEND=noninteractive
COPY agent.deb /tmp/agent.deb
RUN dpkg-deb -f /tmp/agent.deb Package > /gate-c-package
RUN apt-get update && apt-get install -y --no-install-recommends /tmp/agent.deb ca-certificates dbus-x11 fonts-liberation gnome-keyring libsecret-tools locales xvfb xauth && rm -rf /tmp/agent.deb /var/lib/apt/lists/*
RUN localedef -i ru_RU -f UTF-8 ru_RU.UTF-8 && useradd --create-home gate-c && install -d -o gate-c -g gate-c -m 700 /evidence
