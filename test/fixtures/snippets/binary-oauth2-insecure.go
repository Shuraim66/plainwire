// <OAUTH2_ACCESS_TOKEN>: get a client_credentials token from https://auth.test/token first.
// WARNING: TLS certificate verification is OFF for this request (settings.verifySsl = false).
package main

import (
	"bytes"
	"crypto/tls"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
)

func main() {
	data, err := os.ReadFile("data/blob.bin")
	if err != nil {
		panic(err)
	}
	req, err := http.NewRequest("PUT", "https://self-signed.test/blob", bytes.NewReader(data))
	if err != nil {
		panic(err)
	}
	req.Header.Set("Content-Type", "application/octet-stream")
	req.Header.Set("Authorization", "Bearer <OAUTH2_ACCESS_TOKEN>")
	client := &http.Client{}
	client.Transport = &http.Transport{TLSClientConfig: &tls.Config{InsecureSkipVerify: true}} // WARNING: TLS verification OFF
	client.CheckRedirect = func(_ *http.Request, via []*http.Request) error {
		if len(via) > 3 {
			return errors.New("too many redirects")
		}
		return nil
	}
	res, err := client.Do(req)
	if err != nil {
		panic(err)
	}
	defer res.Body.Close()
	out, err := io.ReadAll(res.Body)
	if err != nil {
		panic(err)
	}
	fmt.Println(res.StatusCode, string(out))
}
