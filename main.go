package main

import (
	"log"
	"os"

	"cartomancer/internal/server"
)

func main() {
	cfgPath := "config.json"
	if len(os.Args) > 1 {
		cfgPath = os.Args[1]
	}

	cfg, err := server.LoadConfig(cfgPath)
	if err != nil {
		log.Fatalf("config: %v", err)
	}

	srv, err := server.New(cfg)
	if err != nil {
		log.Fatalf("server init: %v", err)
	}

	log.Fatal(srv.ListenAndServe())
}
