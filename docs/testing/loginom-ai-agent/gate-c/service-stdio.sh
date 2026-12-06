# Sourced by the noninteractive Bash that Desktop uses to exec its packaged service.
# Keep stderr flowing to Desktop so it can still report startup errors.
if [[ ${1-} == */loginom-ai-agent-cli && ${2-} == serve && ${3-} == --service && -n ${GATE_C_STDIO:-} ]]; then
  exec >"$GATE_C_STDIO/service-$$.stdout.log" 2> >(tee "$GATE_C_STDIO/service-$$.stderr.log" >&2)
  unset BASH_ENV GATE_C_STDIO
fi
