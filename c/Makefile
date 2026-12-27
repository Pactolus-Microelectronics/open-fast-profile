# make            the program ofp
# make check      all cases of the suite
# make fuzz       200,000 random inputs, with the sanitizers in SAN
# make firmware   the library alone, freestanding; it must need no outside function
#
# Other compiler:       make CC=clang check
# With sanitizers:      make clean check SAN="-fsanitize=address,undefined"
# If those don't link:  make clean check SAN="-fsanitize=undefined -fsanitize-trap=undefined"
# Firmware for Arm:     make firmware CC=arm-none-eabi-gcc NM=arm-none-eabi-nm ARCH="-mcpu=cortex-m4 -mthumb"

CC      = gcc
NM      = nm
PYTHON  = python
CFLAGS  = -O2 -g
WARN    = -std=c99 -Wall -Wextra -Wpedantic -Wconversion -Wshadow -Werror
SAN     =
ARCH    =
COUNT   = 200000
SEED    = 1
SUITE   = ../suite

ofp: main.c ofp.c ofp.h
	$(CC) $(WARN) $(CFLAGS) $(SAN) main.c ofp.c -o $@

fuzzer: fuzz.c ofp.c ofp.h
	$(CC) $(WARN) $(CFLAGS) $(SAN) fuzz.c ofp.c -o $@

check: ofp
	$(PYTHON) $(SUITE)/run.py -- ./ofp

fuzz: fuzzer
	./fuzzer $(COUNT) $(SEED) $(SUITE)/card-a.hex $(SUITE)/card-b.hex $(wildcard $(SUITE)/*/*.*)

# Without an operating system there is no library to link with. "nm -u" lists what is missing.
firmware: ofp.c ofp.h
	$(CC) $(WARN) $(ARCH) -Os -ffreestanding -c ofp.c -o ofp-firmware.o
	$(NM) -u ofp-firmware.o

clean:
	rm -f ofp ofp.exe fuzzer fuzzer.exe ofp-firmware.o

.PHONY: check fuzz firmware clean
