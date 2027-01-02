# Прототип веб-сервиса: сервер агента и экран с окном Loginom для одного человека. Сборка и запуск — README.md.
FROM ubuntu:24.04@sha256:541f4bc68ba6724c7bbf055e3f8e9fd1be134f690a5521a22e7904249ed82f09

# Xvnc — экран и VNC одним процессом, openbox разворачивает окно, ниже — системные библиотеки закреплённого Chromium.
RUN apt-get update \
  && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends \
    ca-certificates tzdata tigervnc-standalone-server openbox websockify \
    fonts-liberation fonts-dejavu-core \
    libasound2t64 libatk-bridge2.0-0t64 libatk1.0-0t64 libatspi2.0-0t64 libcairo2 libcups2t64 libdbus-1-3 libdrm2 \
    libgbm1 libglib2.0-0t64 libnspr4 libnss3 libpango-1.0-0 libx11-6 libxcb1 libxcomposite1 libxdamage1 libxext6 \
    libxfixes3 libxkbcommon0 libxrandr2 \
  && rm -rf /var/lib/apt/lists/*

# Пакет Ubuntu (1.3.0) старше и тянет Node; с 1.6 адрес WebSocket считается от страницы, и /live/ работает без настройки.
ADD --checksum=sha256:b1003a11b6e6e8d8f7f5e5586daae7f8ca651d8aee0aa155ff9ac841c48f52c6 \
  https://github.com/novnc/noVNC/archive/refs/tags/v1.7.0.tar.gz /tmp/novnc.tar.gz
RUN mkdir /opt/novnc && tar -xzf /tmp/novnc.tar.gz -C /opt/novnc --strip-components=1 && rm /tmp/novnc.tar.gz

COPY --from=cli cli-manifest.json /opt/loginom/
COPY --from=cli resources /opt/loginom/resources
COPY --from=web bin/loginom-ai-agent-cli /usr/local/bin/
# В архиве Chromium два файла закрыты от чужого пользователя, а проверка ресурсов читает все. Песочница — root, 4755.
RUN cd /opt/loginom/resources/loginom/browsers/chromium-*/chrome-linux64 \
  && chmod a+r deb.deps rpm.deps && test "$(stat -c '%u:%g %a' chrome-sandbox)" = "0:0 4755"

COPY openbox.xml /etc/xdg/openbox/rc.xml
COPY entrypoint.sh /usr/local/bin/

RUN useradd --create-home --uid 1200 --user-group agent && install -d -o agent -g agent -m 700 /data
USER agent

# Без UTF-8 закреплённый Chromium молча теряет файлы с кириллицей в имени.
ENV LANG=C.UTF-8 \
  DISPLAY=:1 \
  LOGINOM_AI_AGENT_CLI_PROFILE=/data/profile \
  LOGINOM_AI_AGENT_RESOURCES=/opt/loginom/resources/loginom \
  LOGINOM_AI_AGENT_LIVE_WINDOW=1

EXPOSE 4096 6080
ENTRYPOINT ["entrypoint.sh"]
