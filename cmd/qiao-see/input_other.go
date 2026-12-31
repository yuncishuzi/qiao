//go:build !darwin

package main

// sysSinceInput：别的电脑先不问，宿主照旧自己问。
func sysSinceInput() (float64, bool) { return 0, false }
