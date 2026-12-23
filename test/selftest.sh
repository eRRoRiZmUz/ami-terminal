#!/bin/bash
# Runs the built app under a test identifier and prints its reports. MODES picks some of:
# core restore zsh bash open strange, and ultron (a real answer), idle-hidden, idle-focused, idle-unfocused (40 s of rest).
# Build first: npx tauri build --debug --no-bundle --config src-tauri/dev.conf.json
set -u
root=$(cd "$(dirname "$0")/.." && pwd)
app="$root/src-tauri/target/${PROFILE:-debug}/ami-terminal"
grep -aq "mn.ami.terminal.dev" "$app" || { echo "not a test build: $app"; exit 1; }
dir=$(mktemp -d)
export AMI_TEST_DIR="$dir" ZDOTDIR="$dir/zsh" SHELL=/bin/zsh
mkdir "$ZDOTDIR"
echo "PS1='\$ '; unset HISTFILE" > "$ZDOTDIR/.zshrc"

# An ssh server of our own on this computer, with throwaway keys.
ssh-keygen -q -t ed25519 -N hidden-word -f "$dir/locked"
ssh-keygen -q -t ed25519 -N "" -f "$dir/host"
ssh-keygen -q -t ed25519 -N "" -f "$dir/user"
cp "$dir/user.pub" "$dir/authorized"
printf '%s\n' "Port 22622" "ListenAddress 127.0.0.1" "HostKey $dir/host" "PidFile none" "AuthorizedKeysFile $dir/authorized" \
  "StrictModes no" "UsePAM no" "PasswordAuthentication no" > "$dir/sshd"
/usr/sbin/sshd -D -e -f "$dir/sshd" 2> "$dir/sshd.log" &
sshd=$!
export AMI_TEST_SSH="ssh -F none -p 22622 -i $dir/user -o IdentitiesOnly=yes -o StrictHostKeyChecking=no -o UserKnownHostsFile=/dev/null -tt 127.0.0.1 ZDOTDIR=$ZDOTDIR exec /bin/zsh"

# The marks run in zsh and bash with a home of their own: a prompt, hooks and a history like a user has.
export AMI_TEST_HOME="$dir/home"
mkdir "$AMI_TEST_HOME"
cat > "$AMI_TEST_HOME/.zshrc" <<'END'
setopt prompt_subst inc_append_history
HISTFILE=$HOME/.zsh_history HISTSIZE=100 SAVEHIST=100
PS1=$'%F{red}ӨМНӨХ>%f '
precmd() { : }
autoload -Uz add-zsh-hook
own_hook() { print hook $? }
add-zsh-hook precmd own_hook
END
cat > "$AMI_TEST_HOME/.bash_profile" <<'END'
PS1='\[\e[31m\]ӨМНӨХ>\[\e[0m\] '
own_hook() { echo hook $?; }
PROMPT_COMMAND=own_hook
END
echo 'echo Өглөөний мэнд' | tee "$AMI_TEST_HOME/.zsh_history" > "$AMI_TEST_HOME/.bash_history"
# Ultron's programs and models are only read; what it writes goes to the test home.
if [ -d "$HOME/.ami/openultron" ]; then
  mkdir -p "$AMI_TEST_HOME/.ami/ultron-data"
  ln -s "$HOME/.ami/openultron" "$HOME/.ami/speech" "$AMI_TEST_HOME/.ami/"
fi
models="${OLLAMA_MODELS:-$HOME/.ollama/models}"

state="$HOME/Library/Application Support/mn.ami.terminal.dev"
rm -f "$state/state.json"
code=0
for mode in ${MODES:-core restore zsh bash open strange}; do
  report="$dir/$mode.json"
  echo "== $mode"
  own=()
  rm -rf "$dir/run" && cp -R "$AMI_TEST_HOME" "$dir/run"
  case $mode in
    core | restore) ;;
    bash) own=(-u ZDOTDIR HOME="$dir/run" SHELL=/bin/bash) ;;
    *) own=(-u ZDOTDIR HOME="$dir/run" OLLAMA_MODELS="$models") ;;
  esac
  arg=()
  case $mode in
    open) arg=("$dir/run/Нээх хавтас/it's; echo HACKED; \$(echo HACKED).command") ;;
    strange) arg=("$dir/run/Нээх хавтас/x"$'\n'"echo HACKED"$'\n'".command") ;;
  esac
  if [ ${#arg[@]} -gt 0 ]; then
    rm -f "$state/state.json"
    mkdir "$dir/run/Нээх хавтас"
    printf '#!/bin/sh\necho SCRIPT RAN\n' > "${arg[0]}"
    chmod +x "${arg[0]}"
    touch "$dir/run/Нээх хавтас/ө.md"
  fi
  env ${own[@]+"${own[@]}"} AMI_SELFTEST=$mode AMI_SELFTEST_REPORT="$report" "$app" ${arg[@]+"${arg[@]}"} &
  pid=$!
  for _ in $(seq "${SECONDS_MAX:-60}"); do
    sleep 1
    kill -0 $pid 2>/dev/null || break
    [ -z "${WATCH:-}" ] || "$WATCH" $pid
  done
  if kill -0 $pid 2>/dev/null; then echo "$mode: did not quit"; kill $pid; code=1; fi
  cat "$report" || code=1
  grep -q '"ok": false' "$report" && code=1
done
kill $sshd
echo "sshd: $(tail -2 "$dir/sshd.log")"
echo "shells left: $(pgrep -f 'sleep 30[0-5]' | wc -l)"
rm -rf "$dir"
exit $code
