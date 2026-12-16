package fixture;

import java.util.List;
import java.util.Map;
import org.springframework.boot.context.properties.ConfigurationProperties;
import org.springframework.boot.context.properties.bind.DefaultValue;

/** Typed properties compared with bindConfig() of the Nest client. */
@ConfigurationProperties("binding")
public record BindingProperties(
    @DefaultValue("5432") int port,
    @DefaultValue("10") int maxSize,
    @DefaultValue("false") boolean ssl,
    @DefaultValue("PRIMARY") Mode mode,
    @DefaultValue List<String> replicas,
    @DefaultValue Map<String, String> labels,
    @DefaultValue Pool pool) {

  public enum Mode { PRIMARY, REPLICA }

  public record Pool(@DefaultValue("0") int min) {}
}
