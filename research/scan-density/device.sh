#!/bin/bash
# usage: device.sh SYMBOL  -> results/mlkit-{bundled,gms}-SYMBOL.tsv
# Runs the two app flavours one after the other, each in the foreground (a backgrounded app
# process is frozen by Android's cached-app freezer).
s=$1; cd "$(dirname "$0")"; R=${IMGS:-imgs}; T=${TAG:-}
n=$(ls $R/$s | wc -l)
run() { # flavour pkg activity
  local fl=$1 pkg=$2 act=$3 D=/sdcard/Android/data/$2/files
  if [ -s results/mlkit-$fl$T-$s.tsv ] && [ "$(wc -l < results/mlkit-$fl$T-$s.tsv)" -eq "$n" ]; then return 0; fi
  adb shell mkdir -p $D
  adb push $R/$s/*.png $D/ >/dev/null 2>&1 || { echo "push failed $s"; return 1; }
  adb shell rm -f $D/done-$s $D/results-$s.tsv
  adb shell am force-stop $pkg
  adb shell am start -n $pkg/$act --es dir $s >/dev/null
  local start=$(date +%s)
  until adb shell ls $D/done-$s >/dev/null 2>&1; do
    sleep 5
    if [ $(( $(date +%s) - start )) -gt 3000 ]; then echo "timeout $fl $s"; break; fi
  done
  adb pull $D/results-$s.tsv results/mlkit-$fl$T-$s.tsv >/dev/null 2>&1
  adb shell "rm -f $D/${s}__*.png"
  echo "$fl $s $(( $(date +%s) - start ))s lines=$(wc -l < results/mlkit-$fl$T-$s.tsv)"
}
case " ${FLAVORS:-bundled gms} " in *" bundled "*) run bundled dev.mandel.qrtest .MainActivity;; esac
case " ${FLAVORS:-bundled gms} " in *" gms "*) run gms dev.mandel.qrtest.gms dev.mandel.qrtest.MainActivity;; esac
