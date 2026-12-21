// Main process of the dashboard's launchd job, inside MI.app. macOS decides microphone access
// from the app that owns the process tree, so everything below it (bash, node, the tmux server,
// every session) inherits MI's permission. It must stay alive as the parent: an exec would
// replace this signed image with /bin/bash and bring back the denial.
#include <errno.h>
#include <signal.h>
#include <spawn.h>
#include <stdio.h>
#include <string.h>
#include <sys/wait.h>
#include <unistd.h>

extern char **environ;
static volatile pid_t child_pid = 0;

static void forward_signal(int signal_number) {
  if (child_pid > 0) kill(child_pid, signal_number);
}

int main(int argc, char **argv) {
  if (argc < 2) {
    fprintf(stderr, "usage: mi-launcher <command> [args...]\n");
    return 2;
  }
  struct sigaction action;
  memset(&action, 0, sizeof action);
  action.sa_handler = forward_signal;
  sigemptyset(&action.sa_mask);
  sigaction(SIGTERM, &action, NULL);
  sigaction(SIGINT, &action, NULL);
  sigaction(SIGHUP, &action, NULL);

  // Held until child_pid is set, so a signal during the spawn is forwarded instead of dropped.
  sigset_t forwarded_signals, original_mask;
  sigemptyset(&forwarded_signals);
  sigaddset(&forwarded_signals, SIGTERM);
  sigaddset(&forwarded_signals, SIGINT);
  sigaddset(&forwarded_signals, SIGHUP);
  sigprocmask(SIG_BLOCK, &forwarded_signals, &original_mask);
  posix_spawnattr_t spawn_attributes;
  posix_spawnattr_init(&spawn_attributes);
  posix_spawnattr_setsigmask(&spawn_attributes, &original_mask);
  posix_spawnattr_setflags(&spawn_attributes, POSIX_SPAWN_SETSIGMASK);

  pid_t spawned_pid;
  int spawn_error = posix_spawnp(&spawned_pid, argv[1], NULL, &spawn_attributes, &argv[1], environ);
  if (spawn_error != 0) {
    fprintf(stderr, "mi-launcher: cannot start %s: %s\n", argv[1], strerror(spawn_error));
    return 127;
  }
  child_pid = spawned_pid;
  sigprocmask(SIG_SETMASK, &original_mask, NULL);

  int wait_status = 0;
  while (waitpid(spawned_pid, &wait_status, 0) < 0) {
    if (errno != EINTR) return 1;
  }
  if (WIFSIGNALED(wait_status)) return 128 + WTERMSIG(wait_status);
  return WEXITSTATUS(wait_status);
}
