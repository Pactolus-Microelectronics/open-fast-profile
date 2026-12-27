# SPDX-License-Identifier: Apache-2.0
# make            the program ofp
# make check      all cases of the suite
# make fuzz       200,000 random inputs; other numbers with COUNT=... SEED=...
# make firmware   the library alone, freestanding; "nm" then lists the outside functions it needs
#
# CC=clang        another compiler
# SANITIZE=1      stop at a wrong memory access or at undefined behaviour (Linux: GCC or Clang)
# SANITIZE=trap   only undefined behaviour, but needs no extra library (Windows)
# Run "make clean" before you change one of these.
#
# For Arm:        make firmware CC=arm-none-eabi-gcc NM=arm-none-eabi-nm ARCH="-mcpu=cortex-m4 -mthumb"

CC       = gcc
NM       = nm
CFLAGS   = -O2 -g
WARN     = -std=c99 -Wall -Wextra -Wpedantic -Wconversion -Wshadow -Werror
ARCH     =
COUNT    = 200000
SEED     = 1
SUITE    = ../suite
SANITIZE =

ifeq ($(OS),Windows_NT)
PYTHON = python
else
PYTHON = python3
endif

ifeq ($(SANITIZE),1)
CHECKS = -fsanitize=address,undefined -fno-sanitize-recover=all -fno-omit-frame-pointer
endif
ifeq ($(SANITIZE),trap)
CHECKS = -fsanitize=undefined -fsanitize-trap=undefined
endif

BUILD = $(CC) $(WARN) $(CFLAGS) $(CHECKS)

ofp: main.c ofp.c ofp.h
	$(BUILD) main.c ofp.c -o $@

fuzzer: fuzz.c ofp.c ofp.h
	$(BUILD) fuzz.c ofp.c -o $@

check: ofp
	$(PYTHON) $(SUITE)/run.py -- ./ofp

fuzz: fuzzer
	./fuzzer $(COUNT) $(SEED) $(SUITE)/card-a.hex $(SUITE)/card-b.hex $(wildcard $(SUITE)/*/*.*)

firmware: ofp.c ofp.h
	$(CC) $(WARN) $(ARCH) -Os -ffreestanding -c ofp.c -o ofp-firmware.o
	$(NM) -u ofp-firmware.o

clean:
	rm -f ofp ofp.exe fuzzer fuzzer.exe ofp-firmware.o

.PHONY: check fuzz firmware clean
